import type { Prisma, PrismaClient } from '@prisma/client'
import { z } from 'zod'
import { projectChanged } from '~/live/notify.server'
import { ownerMembership } from '../members.server'
import {
	COMMENT_ROWS_PER_INSERT,
	EXPORT_STORY_ROWS_PER_INSERT,
	exportInsertCount,
	LABEL_ROWS_PER_INSERT,
	MAX_INSERTS_ONE_STORY,
	MAX_INSERTS_PER_REQUEST,
	splitEvery,
} from '../pivotal-import/chunks'
import { createImportToken } from '../pivotal-import/import-token'
import { createLabels, type ImportAuth, requireImportProject } from '../pivotal-import/import.server'
import { type Actor, insertEventRows, type StoryChange, type StoryEventRow, userActor } from '../story-events.server'
import { type ExportHistory, ExportLabelSchema, ExportProjectSchema, type ExportStory, ExportStorySchema } from './format'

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
			iterationLength: true,
			nextStoryNumber: true,
			createdAt: true,
		}),
		labels: z.array(ExportLabelSchema.pick({ name: true, color: true })).max(5000),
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

/** Creates the project with the export's calendar, velocity, counter and labels; private until the owner shares it. */
export async function startExportImport(
	prisma: PrismaClient,
	userId: string,
	input: Extract<ExportImportRequest, { type: 'startExport' }>,
	secret: string,
	now = new Date(),
): Promise<{ projectId: string; importToken: string }> {
	const { project: settings } = input
	const project = await prisma.project.create({
		data: {
			name: input.name,
			userId,
			members: ownerMembership(userId),
			velocity: settings.velocity,
			velocityOverride: settings.velocityOverride,
			iterationLength: settings.iterationLength,
			nextStoryNumber: settings.nextStoryNumber,
			createdAt: new Date(settings.createdAt),
		},
		select: { id: true },
	})
	const colors = new Map<string, string>()
	for (const label of input.labels) if (!colors.has(label.name)) colors.set(label.name, label.color)
	await createLabels(prisma, project.id, [...colors.keys()], colors)
	return { projectId: project.id, importToken: await createImportToken(secret, userId, project.id, now) }
}

function historyActor(entry: ExportHistory, user: { id: string; email: string }, keyIds: Map<string, string>): Actor {
	switch (entry.actorType) {
		case 'import':
			return { userId: null, keyId: null, label: entry.actor }
		case 'person':
			return { userId: entry.actor === user.email ? user.id : UNMATCHED_ACTOR_ID, keyId: null, label: entry.actor }
		case 'agent': {
			const keyId = keyIds.get(entry.actor)
			return keyId
				? { userId: user.id, keyId, label: entry.actor }
				: { userId: null, keyId: UNMATCHED_ACTOR_ID, label: entry.actor }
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
	const [labels, keys] = await Promise.all([
		prisma.label.findMany({ where: { projectId }, select: { id: true, name: true } }),
		prisma.apiKey.findMany({ where: { userId: user.id }, select: { id: true, name: true } }),
	])
	const labelIds = new Map<string, string>()
	for (const label of labels) if (!labelIds.has(label.name)) labelIds.set(label.name, label.id)
	const keyIds = new Map(keys.map(k => [k.name, k.id]))
	const nextId = orderedIds()

	const storyRows: Prisma.StoryCreateManyInput[] = []
	const commentRows: Prisma.CommentCreateManyInput[] = []
	const labelRows: Prisma.StoryLabelCreateManyInput[] = []
	const events: StoryEventRow[] = []
	for (const story of stories) {
		const id = crypto.randomUUID()
		const release = story.type === 'release'
		storyRows.push({
			id,
			number: story.number,
			projectId,
			title: story.title,
			description: story.description,
			type: story.type,
			state: story.state,
			points: release ? null : story.points,
			priority: story.priority,
			iteration: story.iteration,
			position: story.position,
			deadline: release ? story.deadline : null,
			acceptedAt: story.acceptedAt === null ? null : new Date(story.acceptedAt),
			startedAt: story.startedAt === null ? null : new Date(story.startedAt),
			startedByKeyId: story.startedBy === null ? null : (keyIds.get(story.startedBy) ?? null),
			blockedReason: story.blockedReason,
			proofUrl: story.proofUrl,
			createdAt: new Date(story.createdAt),
			updatedAt: new Date(story.updatedAt),
		})
		for (const comment of story.comments) {
			commentRows.push({ id: nextId(), storyId: id, content: comment.body, createdAt: new Date(comment.createdAt) })
		}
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
			events.push(event(historyActor(entry, user, keyIds), change, new Date(entry.at)))
		}
		events.push(event(userActor(user), { field: 'imported', oldValue: story.id, newValue: null }, now))
	}

	for (const rows of splitEvery(storyRows, EXPORT_STORY_ROWS_PER_INSERT)) await prisma.story.createMany({ data: rows })
	for (const rows of splitEvery(commentRows, COMMENT_ROWS_PER_INSERT)) await prisma.comment.createMany({ data: rows })
	for (const rows of splitEvery(labelRows, LABEL_ROWS_PER_INSERT)) await prisma.storyLabel.createMany({ data: rows })
	await insertEventRows(prisma, events)
	projectChanged(prisma, projectId)
	return { imported: stories.length }
}
