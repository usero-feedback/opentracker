import type { Prisma, PrismaClient } from '@prisma/client'
import { z } from 'zod'
import { githubActor } from '~/github/actor'
import { importPrivateRepos } from '~/github/repos.server'
import { projectChanged } from '~/live/notify.server'
import { queueWebhook } from '~/webhooks/queue.server'
import { listMembers, type MemberRow, normaliseEmail, ownerMembership } from '../members.server'
import { canOwnStories } from '../owners'
import {
	EXPORT_COMMENT_ROWS_PER_INSERT,
	EXPORT_STORY_ROWS_PER_INSERT,
	exportInsertCount,
	LABEL_ROWS_PER_INSERT,
	MAX_INSERTS_ONE_STORY,
	MAX_INSERTS_PER_REQUEST,
	OWNER_ROWS_PER_INSERT,
	splitEvery,
} from '../pivotal-import/chunks'
import { createImportToken } from '../pivotal-import/import-token'
import { createImportedEpics, createLabels, type ImportAuth, requireImportProject } from '../pivotal-import/import.server'
import { importedPivotalId } from '../pivotal-id'
import { serializeSchedule } from '../project-settings'
import { type Actor, insertEventRows, type StoryChange, type StoryEventRow, userActor } from '../story-events.server'
import { isWaiting } from '../waiting'
import {
	ExportEpicSchema,
	type ExportHistory,
	ExportLabelSchema,
	ExportProjectSchema,
	type ExportStory,
	ExportStorySchema,
	impossibleDeadline,
} from './format'

// Marks a history actor with no match here: a person or key the importer doesn't have keeps its name and kind
export const UNMATCHED_ACTOR_ID = 'imported'

const uniqueNumbers = (stories: ExportStory[]) => new Set(stories.map(s => s.number)).size === stories.length

export const ExportImportRequestSchema = z.discriminatedUnion('type', [
	z.object({
		type: z.literal('startExport'),
		name: z.string().trim().min(1, 'Project name is required').max(200),
		project: ExportProjectSchema.pick({
			velocity: true,
			velocityOverride: true,
			velocityWindow: true,
			iterationLength: true,
			iterationSchedule: true,
			pointScale: true,
			estimateBugsAndChores: true,
			nextStoryNumber: true,
			privateRepos: true,
			createdAt: true,
		}),
		labels: z.array(ExportLabelSchema.pick({ name: true, color: true })).max(5000),
		epics: z
			.array(ExportEpicSchema.pick({ label: true, description: true, createdAt: true }))
			.max(5000)
			.default([]),
	}),
	z.object({
		type: z.literal('exportStories'),
		projectId: z.string().min(1),
		importToken: z.string().min(1),
		stories: z
			.array(ExportStorySchema)
			.min(1)
			.refine(
				stories => exportInsertCount(stories) <= (stories.length === 1 ? MAX_INSERTS_ONE_STORY : MAX_INSERTS_PER_REQUEST),
				'Too many stories in one request',
			)
			.refine(uniqueNumbers, 'A story number appears twice'),
	}),
])
export type ExportImportRequest = z.infer<typeof ExportImportRequestSchema>

/** Creates the project with the export's settings, counter, labels and epics; private until the owner shares it. */
export async function startExportImport(
	prisma: PrismaClient,
	userId: string,
	input: Extract<ExportImportRequest, { type: 'startExport' }>,
	secret: string,
	now = new Date(),
): Promise<{ projectId: string; importToken: string }> {
	const { project: settings } = input
	const schedule = settings.iterationSchedule?.map(s => ({ from: s.from, start: new Date(s.start), length: s.length }))
	const project = await prisma.project.create({
		data: {
			name: input.name,
			userId,
			members: ownerMembership(userId),
			velocity: settings.velocity,
			velocityOverride: settings.velocityOverride,
			velocityWindow: settings.velocityWindow,
			iterationLength: settings.iterationLength,
			iterationSchedule: schedule ? serializeSchedule(schedule) : null,
			pointScale: settings.pointScale,
			estimateBugsAndChores: settings.estimateBugsAndChores,
			nextStoryNumber: settings.nextStoryNumber,
			pivotalIdsFrom: null,
			createdAt: new Date(settings.createdAt),
		},
		select: { id: true },
	})
	await importPrivateRepos(prisma, project.id, settings.privateRepos)
	const colors = new Map<string, string>()
	for (const label of input.labels) if (!colors.has(label.name)) colors.set(label.name, label.color)
	await createLabels(prisma, project.id, [...new Set([...colors.keys(), ...input.epics.map(e => e.label)])], colors)
	await createImportedEpics(prisma, project.id, input.epics, now)
	return { projectId: project.id, importToken: await createImportToken(secret, userId, project.id, now) }
}

type FindMember = (email: string) => MemberRow | undefined

/** The requester, owners and comment authors who aren't on this project, as one line for the story's "imported" row. */
export function unmatchedPeople(story: ExportStory, findMember: FindMember): string | null {
	const parts: string[] = []
	if (story.requester !== null && !findMember(story.requester)) parts.push(`requester ${story.requester}`)
	for (const owner of story.owners) if (!findMember(owner)) parts.push(`owner ${owner}`)
	// Numbered oldest first, as the file lists them
	const comments = new Map<string, number[]>()
	for (const [i, { author }] of story.comments.entries()) {
		if (author === null || findMember(author)) continue
		comments.set(author, [...(comments.get(author) ?? []), i + 1])
	}
	for (const [author, numbers] of comments)
		parts.push(`${numbers.length === 1 ? 'comment' : 'comments'} ${numbers.join(', ')} by ${author}`)
	return parts.length === 0 ? null : `Not on this project: ${parts.join('; ')}`
}

/** What the import couldn't bring over for this story, for its "imported" row; null when it all came. */
function leftOut(story: ExportStory, findMember: FindMember): string | null {
	const people = unmatchedPeople(story, findMember)
	const deadline = impossibleDeadline(story)
	if (deadline === null) return people
	const note = `Deadline left out, not a real date: ${deadline}`
	return people === null ? note : `${people}. ${note}`
}

function historyActor(entry: ExportHistory, userId: string, findMember: FindMember, keyIds: Map<string, string>): Actor {
	switch (entry.actorType) {
		case 'import':
			return { userId: null, keyId: null, label: entry.actor }
		case 'github':
			return githubActor(entry.actor)
		case 'person':
			return { userId: findMember(entry.actor)?.userId ?? UNMATCHED_ACTOR_ID, keyId: null, label: entry.actor }
		case 'agent': {
			const keyId = keyIds.get(entry.actor)
			return keyId ? { userId, keyId, label: entry.actor } : { userId: null, keyId: UNMATCHED_ACTOR_ID, label: entry.actor }
		}
	}
}

/** Ids that sort in the order given, so comments and history made in the same millisecond keep their order. */
function orderedIds(): () => string {
	const batch = crypto.randomUUID()
	let next = 0
	return () => `${batch}-${(next++).toString(36).padStart(8, '0')}`
}

/** Inserts one chunk with the numbers, positions, states, comments and history the export gave them. */
export async function importExportStories(
	prisma: PrismaClient,
	user: { id: string; email: string },
	projectId: string,
	stories: ExportStory[],
	auth: ImportAuth,
	now = new Date(),
): Promise<{ imported: number }> {
	await requireImportProject(prisma, user.id, projectId, auth, now)

	const existing = await prisma.label.findMany({ where: { projectId }, select: { name: true } })
	const known = new Set(existing.map(l => l.name))
	await createLabels(
		prisma,
		projectId,
		[...new Set(stories.flatMap(s => s.labels))].filter(name => !known.has(name)),
	)
	const [labels, keys, members] = await Promise.all([
		prisma.label.findMany({ where: { projectId }, select: { id: true, name: true } }),
		prisma.apiKey.findMany({ where: { userId: user.id }, select: { id: true, name: true } }),
		listMembers(prisma, projectId),
	])
	const membersByEmail = new Map(members.map(m => [normaliseEmail(m.email), m]))
	const findMember: FindMember = email => membersByEmail.get(normaliseEmail(email))
	const labelIds = new Map<string, string>()
	for (const label of labels) if (!labelIds.has(label.name)) labelIds.set(label.name, label.id)
	const keyIds = new Map(keys.map(k => [k.name, k.id]))
	const nextId = orderedIds()

	const storyRows: Prisma.StoryCreateManyInput[] = []
	const commentRows: Prisma.CommentCreateManyInput[] = []
	const labelRows: Prisma.StoryLabelCreateManyInput[] = []
	const ownerRows: Prisma.StoryOwnerCreateManyInput[] = []
	const events: StoryEventRow[] = []
	for (const story of stories) {
		const id = crypto.randomUUID()
		const release = story.type === 'release'
		storyRows.push({
			id,
			number: story.number,
			pivotalId: story.pivotalId ?? importedPivotalId(story.description),
			projectId,
			title: story.title,
			description: story.description,
			type: story.type,
			state: story.state,
			points: release ? null : story.points,
			priority: story.priority,
			iteration: story.iteration,
			position: story.position,
			deadline: release && impossibleDeadline(story) === null ? story.deadline : null,
			acceptedAt: story.acceptedAt === null ? null : new Date(story.acceptedAt),
			finishedAt:
				story.finishedAt === null || !isWaiting(story.state)
					? null
					: new Date(Math.min(Date.parse(story.finishedAt), now.getTime())),
			// Never after the import: a later start is one made here, and its card names the key's owner
			startedAt: story.startedAt === null ? null : new Date(Math.min(Date.parse(story.startedAt), now.getTime())),
			startedByKeyId: story.startedBy === null ? null : (keyIds.get(story.startedBy) ?? null),
			blockedReason: story.blockedReason,
			proofUrl: story.proofUrl,
			requestedById: story.requester === null ? null : (findMember(story.requester)?.userId ?? null),
			createdAt: new Date(story.createdAt),
			updatedAt: new Date(story.updatedAt),
		})
		for (const comment of story.comments) {
			commentRows.push({
				id: nextId(),
				storyId: id,
				content: comment.body,
				authorId: comment.author === null ? null : (findMember(comment.author)?.userId ?? null),
				githubLogin: comment.githubLogin,
				createdAt: new Date(comment.createdAt),
			})
		}
		const ownerIds = new Set(
			story.owners.flatMap(email => {
				const member = findMember(email)
				return member && canOwnStories(member.role) ? [member.userId] : []
			}),
		)
		// A millisecond apart keeps the file's order
		for (const [n, userId] of [...ownerIds].entries())
			ownerRows.push({ storyId: id, userId, createdAt: new Date(now.getTime() + n) })
		for (const name of new Set(story.labels)) {
			const labelId = labelIds.get(name)
			if (labelId) labelRows.push({ storyId: id, labelId })
		}
		const event = (actor: Actor, change: StoryChange, at: Date): StoryEventRow => ({
			id: nextId(),
			storyId: id,
			projectId,
			actorUserId: actor.userId,
			actorKeyId: actor.keyId,
			actorLabel: actor.label,
			...change,
			createdAt: at,
		})
		for (const entry of story.history) {
			const change = { field: entry.field, oldValue: entry.from, newValue: entry.to }
			events.push(event(historyActor(entry, user.id, findMember, keyIds), change, new Date(entry.at)))
		}
		const imported: StoryChange = { field: 'imported', oldValue: story.id, newValue: leftOut(story, findMember) }
		events.push(event(userActor(user), imported, now))
	}

	for (const rows of splitEvery(storyRows, EXPORT_STORY_ROWS_PER_INSERT)) await prisma.story.createMany({ data: rows })
	for (const rows of splitEvery(commentRows, EXPORT_COMMENT_ROWS_PER_INSERT)) await prisma.comment.createMany({ data: rows })
	for (const rows of splitEvery(labelRows, LABEL_ROWS_PER_INSERT)) await prisma.storyLabel.createMany({ data: rows })
	for (const rows of splitEvery(ownerRows, OWNER_ROWS_PER_INSERT)) await prisma.storyOwner.createMany({ data: rows })
	await insertEventRows(prisma, events)
	projectChanged(prisma, projectId)
	queueWebhook(prisma, projectId, userActor(user), { kind: 'import', stories: stories.length })
	return { imported: stories.length }
}
