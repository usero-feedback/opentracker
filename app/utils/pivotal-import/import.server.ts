import type { Prisma, PrismaClient } from '@prisma/client'
import { z } from 'zod'
import { projectChanged } from '~/live/notify.server'
import { queueWebhook } from '~/webhooks/queue.server'
import { BLOCKED_REASON_MAX } from '../blocked'
import { waitChain, waitsOf } from '../blockers'
import { projectWaits } from '../blockers.server'
import { deadlineArg } from '../deadline'
import { EPIC_DESCRIPTION_MAX } from '../epics'
import { defaultLabelColor } from '../label-colors'
import { boardAccess, canEdit, membershipOf } from '../board-access'
import { listMembers, ownerMembership } from '../members.server'
import { canOwnStories, matchesMember, MAX_OWNERS } from '../owners'
import { readChunks } from '../id-chunks'
import { fixedCalendar, iterationNumberAt, iterationStartDate, type IterationCalendar } from '../iterations'
import {
	ANY_SCALE_POINTS,
	CALENDAR_SELECT,
	DEFAULT_POINT_SCALE,
	POINT_SCALE_NAMES,
	pointScaleOf,
	pointsRefusal,
	projectCalendar,
	type PointScale,
} from '../project-settings'
import { proofUrlArg } from '../proof-url'
import { eventRows, IMPORT_ACTOR, insertEventRows, type StoryEventRow } from '../story-events.server'
import { pivotalIdArg } from '../pivotal-id'
import { createImportToken, isValidImportToken } from './import-token'
import { IMPORT_TEXT_MAX } from './mapping'
import {
	BLOCKER_ROWS_PER_INSERT,
	COMMENT_ROWS_PER_INSERT,
	EPIC_ROWS_PER_INSERT,
	insertCount,
	LABEL_ROWS_PER_INSERT,
	MAX_BLOCKERS_PER_REQUEST,
	MAX_INSERTS_PER_REQUEST,
	NEW_LABEL_ROWS_PER_INSERT,
	OWNER_ROWS_PER_INSERT,
	splitEvery,
	STORY_ROWS_PER_INSERT,
} from './chunks'

// Project.iterationLength's schema default
const DEFAULT_ITERATION_LENGTH = 7
const isoDate = z.iso.datetime()
const labelName = z.string().trim().min(1).max(100)

const ImportEpicsSchema = z
	.array(z.object({ label: labelName, description: z.string().max(EPIC_DESCRIPTION_MAX), createdAt: isoDate.nullable() }))
	.max(2000)

const ImportStorySchema = z
	.object({
		number: z.number().int().min(1).max(10_000_000),
		pivotalId: pivotalIdArg.nullable().default(null),
		title: z.string().trim().min(1).max(5000),
		description: z.string().max(IMPORT_TEXT_MAX),
		type: z.enum(['feature', 'bug', 'chore', 'release']),
		state: z.enum(['unscheduled', 'unstarted', 'started', 'finished', 'delivered', 'accepted', 'rejected', 'closed']),
		// Checked against the project's own scale when the chunk is saved
		points: z
			.number()
			.int()
			.refine(points => ANY_SCALE_POINTS.includes(points), 'Not on any point scale')
			.nullable(),
		priority: z.boolean(),
		position: z.number().finite(),
		deadline: deadlineArg.nullable(),
		createdAt: isoDate.nullable(),
		acceptedAt: isoDate.nullable(),
		blockedReason: z.string().trim().min(1).max(BLOCKED_REASON_MAX).nullable().default(null),
		proofUrl: proofUrlArg.nullable().default(null),
		labels: z.array(labelName).max(100),
		comments: z.array(z.object({ content: z.string().min(1).max(IMPORT_TEXT_MAX), createdAt: isoDate.nullable() })).max(2000),
		// Names or emails that match someone on the project; anyone else is a note in the description
		requestedBy: z.string().trim().min(1).max(320).nullable().default(null),
		ownedBy: z.array(z.string().trim().min(1).max(320)).max(MAX_OWNERS).default([]),
	})
	.refine(story => story.type !== 'release' || story.points === null, 'Releases cannot carry points')

export const ImportRequestSchema = z.discriminatedUnion('type', [
	z.object({
		type: z.literal('start'),
		name: z.string().trim().min(1, 'Project name is required').max(200),
		projectStart: isoDate.nullable(),
		iterationLength: z.number().int().min(1).max(30).nullable(),
		velocity: z.number().int().min(1).max(100).nullable(),
		pointScale: z.enum(POINT_SCALE_NAMES).default(DEFAULT_POINT_SCALE),
		estimateBugsAndChores: z.boolean().default(false),
		labels: z.array(labelName).max(2000),
		// Past every story in the file, so one filed during the import can't take a number the file's text already names
		nextStoryNumber: z.number().int().min(1).max(10_000_001),
	}),
	// After the start, because a description can link to stories on the new board
	z.object({ type: z.literal('epics'), projectId: z.string().min(1), importToken: z.string().min(1), epics: ImportEpicsSchema }),
	z.object({
		type: z.literal('stories'),
		projectId: z.string().min(1),
		importToken: z.string().min(1),
		stories: z
			.array(ImportStorySchema)
			.min(1)
			.refine(stories => insertCount(stories) <= MAX_INSERTS_PER_REQUEST, 'Too many stories in one request'),
	}),
	// After every story, since one can wait for a story in a later chunk; by number, for either kind of import
	z.object({
		type: z.literal('blockers'),
		projectId: z.string().min(1),
		importToken: z.string().min(1),
		blockers: z
			.array(z.object({ story: z.number().int().min(1).max(10_000_000), blockedBy: z.number().int().min(1).max(10_000_000) }))
			.min(1)
			.max(MAX_BLOCKERS_PER_REQUEST),
	}),
	z.object({ type: z.literal('abort'), projectId: z.string().min(1), importToken: z.string().min(1) }),
])
export type ImportRequest = z.infer<typeof ImportRequestSchema>
// The scale and bug estimating are optional in a start request
type StartInput = Extract<z.input<typeof ImportRequestSchema>, { type: 'start' }>
type ImportStoryInput = z.infer<typeof ImportStorySchema>

export class ImportNotFoundError extends Error {}
/** A chunk that doesn't fit the project, such as points off its scale. */
export class ImportRejectedError extends Error {}

// What a chunk or abort must carry: the token startImport handed out for this project
export interface ImportAuth {
	secret: string
	token: string
}

async function requireImportToken(userId: string, projectId: string, auth: ImportAuth, now: Date): Promise<void> {
	if (!(await isValidImportToken(auth.secret, userId, projectId, auth.token, now))) {
		throw new ImportNotFoundError('Import not found. Start the import again.')
	}
}

/** Creates the project with Pivotal's calendar and velocity, plus every label in the export. */
export async function startImport(
	prisma: PrismaClient,
	userId: string,
	input: StartInput,
	secret: string,
	now = new Date(),
): Promise<{ projectId: string; importToken: string }> {
	const project = await prisma.project.create({
		data: {
			...importedProjectFields(input, now),
			name: input.name,
			userId,
			members: ownerMembership(userId),
			nextStoryNumber: input.nextStoryNumber,
			pivotalIdsFrom: null,
		},
		select: { id: true },
	})
	await createLabels(prisma, project.id, [...new Set(input.labels)])
	return { projectId: project.id, importToken: await createImportToken(secret, userId, project.id, now) }
}

// Pivotal's average is the initial velocity; starting on Pivotal's current iteration keeps the weekday and older accepts out.
export function importedProjectFields(
	input: Pick<StartInput, 'projectStart' | 'iterationLength' | 'velocity' | 'pointScale' | 'estimateBugsAndChores'>,
	now: Date,
): {
	createdAt: Date | undefined
	iterationLength: number | undefined
	velocity: number | undefined
	pointScale: PointScale
	estimateBugsAndChores: boolean
} {
	const iterationLength = input.iterationLength ?? undefined
	const pivotalStart = input.projectStart
		? fixedCalendar(new Date(input.projectStart), iterationLength ?? DEFAULT_ITERATION_LENGTH)
		: null
	return {
		createdAt: pivotalStart ? iterationStartDate(pivotalStart, iterationNumberAt(pivotalStart, now)) : undefined,
		iterationLength,
		velocity: input.velocity ?? undefined,
		pointScale: input.pointScale ?? DEFAULT_POINT_SCALE,
		estimateBugsAndChores: input.estimateBugsAndChores ?? false,
	}
}

/** Board slot for an imported story, the way applyStoryState and acceptStory place a live one. */
export function placement(
	story: Pick<ImportStoryInput, 'state' | 'acceptedAt'>,
	calendar: IterationCalendar,
	now: Date,
): { iteration: number | null; acceptedAt: Date | null } {
	if (story.state === 'unscheduled' || story.state === 'closed') return { iteration: null, acceptedAt: null }
	if (story.state !== 'accepted') return { iteration: iterationNumberAt(calendar, now), acceptedAt: null }
	const acceptedAt = story.acceptedAt ? new Date(story.acceptedAt) : now
	return { iteration: iterationNumberAt(calendar, acceptedAt), acceptedAt }
}

/** Inserts one chunk. */
export async function importStories(
	prisma: PrismaClient,
	userId: string,
	projectId: string,
	stories: ImportStoryInput[],
	auth: ImportAuth,
	now = new Date(),
): Promise<{ imported: number }> {
	const project = await requireImportProject(prisma, userId, projectId, auth, now)
	const rules = { pointScale: pointScaleOf(project.pointScale), estimateBugsAndChores: project.estimateBugsAndChores }
	for (const story of stories) {
		const refusal = story.points === null ? null : pointsRefusal(story.points, story.type, rules)
		if (refusal) throw new ImportRejectedError(`"${story.title.slice(0, 80)}": ${refusal}`)
	}

	projectChanged(prisma, projectId, 'everything')
	const existing = await prisma.label.findMany({ where: { projectId }, select: { name: true } })
	const known = new Set(existing.map(l => l.name))
	await createLabels(
		prisma,
		projectId,
		[...new Set(stories.flatMap(s => s.labels))].filter(name => !known.has(name)),
	)
	const [labels, members] = await Promise.all([
		prisma.label.findMany({ where: { projectId }, select: { id: true, name: true } }),
		listMembers(prisma, projectId),
	])
	const labelIds = new Map(labels.map(l => [l.name, l.id]))
	const memberNamed = (name: string) => members.find(m => matchesMember(name, m.email))
	const calendar = projectCalendar(project)

	const storyRows: Prisma.StoryCreateManyInput[] = []
	const commentRows: Prisma.CommentCreateManyInput[] = []
	const labelRows: Prisma.StoryLabelCreateManyInput[] = []
	const ownerRows: Prisma.StoryOwnerCreateManyInput[] = []
	const createdEvents: StoryEventRow[] = []
	for (const story of stories) {
		const id = crypto.randomUUID()
		const createdAt = story.createdAt ? new Date(story.createdAt) : now
		const { iteration, acceptedAt } = placement(story, calendar, now)
		storyRows.push({
			id,
			number: story.number,
			pivotalId: story.pivotalId,
			projectId,
			title: story.title,
			description: story.description,
			type: story.type,
			state: story.state,
			points: story.points,
			priority: story.priority,
			iteration,
			position: story.position,
			deadline: story.type === 'release' ? story.deadline : null,
			acceptedAt,
			blockedReason: story.blockedReason,
			proofUrl: story.proofUrl,
			// Pivotal's requester when they're on the project, else the importer; each comment names its Pivotal author in its text
			requestedById: (story.requestedBy === null ? undefined : memberNamed(story.requestedBy)?.userId) ?? userId,
			createdAt,
			updatedAt: now,
		})
		createdEvents.push(...eventRows(IMPORT_ACTOR, projectId, id, [{ field: 'created', oldValue: null, newValue: story.title }]))
		for (const comment of story.comments) {
			commentRows.push({
				storyId: id,
				content: comment.content,
				createdAt: comment.createdAt ? new Date(comment.createdAt) : createdAt,
			})
		}
		for (const name of new Set(story.labels)) {
			const labelId = labelIds.get(name)
			if (labelId) labelRows.push({ storyId: id, labelId })
		}
		const ownerIds = new Set(
			story.ownedBy.flatMap(name => {
				const member = memberNamed(name)
				return member && canOwnStories(member.role) ? [member.userId] : []
			}),
		)
		// A millisecond apart keeps Pivotal's order
		for (const [n, ownerId] of [...ownerIds].entries())
			ownerRows.push({ storyId: id, userId: ownerId, createdAt: new Date(now.getTime() + n) })
	}

	for (const rows of splitEvery(storyRows, STORY_ROWS_PER_INSERT)) await prisma.story.createMany({ data: rows })
	for (const rows of splitEvery(commentRows, COMMENT_ROWS_PER_INSERT)) await prisma.comment.createMany({ data: rows })
	for (const rows of splitEvery(labelRows, LABEL_ROWS_PER_INSERT)) await prisma.storyLabel.createMany({ data: rows })
	for (const rows of splitEvery(ownerRows, OWNER_ROWS_PER_INSERT)) await prisma.storyOwner.createMany({ data: rows })
	await insertEventRows(prisma, createdEvents)
	queueWebhook(prisma, projectId, IMPORT_ACTOR, { kind: 'import', stories: stories.length })
	return { imported: stories.length }
}

/** The export's epics, on labels the start already made. */
export async function importEpics(
	prisma: PrismaClient,
	userId: string,
	projectId: string,
	epics: z.infer<typeof ImportEpicsSchema>,
	auth: ImportAuth,
	now = new Date(),
): Promise<{ imported: number }> {
	await requireImportProject(prisma, userId, projectId, auth, now)
	projectChanged(prisma, projectId, 'everything')
	await createImportedEpics(prisma, projectId, epics, now)
	return { imported: epics.length }
}

/** Links imported stories to the ones they wait for. One that isn't here, or would close a loop, is left out. */
export async function importBlockers(
	prisma: PrismaClient,
	userId: string,
	projectId: string,
	blockers: ReadonlyArray<{ story: number; blockedBy: number }>,
	auth: ImportAuth,
	now = new Date(),
): Promise<{ imported: number }> {
	await requireImportProject(prisma, userId, projectId, auth, now)
	const [stories, saved] = await Promise.all([
		readChunks([...new Set(blockers.flatMap(b => [b.story, b.blockedBy]))], chunk =>
			prisma.story.findMany({ where: { projectId, number: { in: chunk } }, select: { id: true, number: true } }),
		),
		projectWaits(prisma, projectId),
	])
	const ids = new Map(stories.map(s => [s.number, s.id]))
	const waits = waitsOf([...saved].flatMap(([storyId, own]) => own.map(id => [storyId, id] as const)))
	const rows: Prisma.StoryBlockerCreateManyInput[] = []
	for (const { story, blockedBy } of blockers) {
		const storyId = ids.get(story)
		const blockerId = ids.get(blockedBy)
		if (storyId === undefined || blockerId === undefined) continue
		const own = waits.get(storyId) ?? []
		if (own.includes(blockerId) || waitChain(waits, blockerId, storyId)) continue
		waits.set(storyId, [...own, blockerId])
		rows.push({ storyId, blockerId, projectId, createdAt: now })
	}
	projectChanged(prisma, projectId, 'everything')
	for (const chunk of splitEvery(rows, BLOCKER_ROWS_PER_INSERT)) await prisma.storyBlocker.createMany({ data: chunk })
	return { imported: rows.length }
}

export async function requireImportProject(prisma: PrismaClient, userId: string, projectId: string, auth: ImportAuth, now: Date) {
	await requireImportToken(userId, projectId, auth, now)
	const project = await prisma.project.findUnique({
		where: { id: projectId },
		select: {
			isPublic: true,
			members: membershipOf(userId),
			pointScale: true,
			estimateBugsAndChores: true,
			...CALENDAR_SELECT,
		},
	})
	if (!project || !canEdit(boardAccess(project))) throw new ImportNotFoundError('Project not found')
	return project
}

/** Removes a half-imported project after a failed chunk; only the import that created it, while it is still running. */
export async function abortImport(
	prisma: PrismaClient,
	userId: string,
	projectId: string,
	auth: ImportAuth,
	now = new Date(),
): Promise<void> {
	await requireImportToken(userId, projectId, auth, now)
	await prisma.project.deleteMany({ where: { id: projectId, userId } })
}

/** Epics for labels already created, one per label, in the order given. */
export async function createImportedEpics(
	prisma: PrismaClient,
	projectId: string,
	epics: ReadonlyArray<{ label: string; description: string | null; createdAt: string | null }>,
	now: Date,
): Promise<void> {
	if (epics.length === 0) return
	const labels = await prisma.label.findMany({ where: { projectId }, select: { id: true, name: true } })
	const labelIds = new Map(labels.map(l => [l.name, l.id]))
	const rows = new Map<string, Prisma.EpicCreateManyInput>()
	for (const epic of epics) {
		const labelId = labelIds.get(epic.label)
		if (labelId === undefined || rows.has(labelId)) continue
		rows.set(labelId, {
			projectId,
			labelId,
			position: rows.size,
			description: epic.description ? epic.description : null,
			createdAt: epic.createdAt === null ? now : new Date(epic.createdAt),
		})
	}
	for (const chunk of splitEvery([...rows.values()], EPIC_ROWS_PER_INSERT)) await prisma.epic.createMany({ data: chunk })
}

export async function createLabels(
	prisma: PrismaClient,
	projectId: string,
	names: string[],
	colors: ReadonlyMap<string, string> = new Map(),
): Promise<void> {
	const rows = names.map(name => ({ projectId, name, color: colors.get(name) ?? defaultLabelColor(name) }))
	for (const chunk of splitEvery(rows, NEW_LABEL_ROWS_PER_INSERT)) await prisma.label.createMany({ data: chunk })
}
