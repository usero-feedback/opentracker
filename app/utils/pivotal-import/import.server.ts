import type { Prisma, PrismaClient } from '@prisma/client'
import { z } from 'zod'
import { defaultLabelColor } from '~/mcp/tools/createLabel'
import { iterationNumberAt, iterationStartDate } from '../iterations'
import {
	COMMENT_ROWS_PER_INSERT,
	insertCount,
	LABEL_ROWS_PER_INSERT,
	MAX_INSERTS_PER_REQUEST,
	NEW_LABEL_ROWS_PER_INSERT,
	splitEvery,
	STORY_ROWS_PER_INSERT,
} from './chunks'

// Project.iterationLength's schema default
const DEFAULT_ITERATION_LENGTH = 7
const isoDate = z.iso.datetime()
const labelName = z.string().trim().min(1).max(100)

const ImportStorySchema = z
	.object({
		title: z.string().trim().min(1).max(5000),
		description: z.string().max(200_000),
		type: z.enum(['feature', 'bug', 'chore', 'release']),
		state: z.enum(['unscheduled', 'unstarted', 'started', 'finished', 'delivered', 'accepted', 'rejected']),
		points: z.union([z.literal(1), z.literal(2), z.literal(4), z.literal(8)]).nullable(),
		priority: z.boolean(),
		position: z.number().finite(),
		deadline: z
			.string()
			.regex(/^\d{4}-\d{2}-\d{2}$/)
			.nullable(),
		createdAt: isoDate.nullable(),
		acceptedAt: isoDate.nullable(),
		labels: z.array(labelName).max(100),
		comments: z.array(z.object({ content: z.string().min(1).max(200_000), createdAt: isoDate.nullable() })).max(2000),
	})
	.refine(story => story.type !== 'release' || story.points === null, 'Releases cannot carry points')

export const ImportRequestSchema = z.discriminatedUnion('type', [
	z.object({
		type: z.literal('start'),
		name: z.string().trim().min(1, 'Project name is required').max(200),
		projectStart: isoDate.nullable(),
		iterationLength: z.number().int().min(1).max(30).nullable(),
		velocity: z.number().int().min(1).max(100).nullable(),
		labels: z.array(labelName).max(2000),
	}),
	z.object({
		type: z.literal('stories'),
		projectId: z.string().min(1),
		stories: z
			.array(ImportStorySchema)
			.min(1)
			.refine(stories => insertCount(stories) <= MAX_INSERTS_PER_REQUEST, 'Too many stories in one request'),
	}),
	z.object({ type: z.literal('abort'), projectId: z.string().min(1) }),
])
export type ImportRequest = z.infer<typeof ImportRequestSchema>
type ImportStoryInput = z.infer<typeof ImportStorySchema>

export class ImportNotFoundError extends Error {}

/** Creates the project with Pivotal's calendar and velocity, plus every label the export uses. */
export async function startImport(
	prisma: PrismaClient,
	userId: string,
	input: Extract<ImportRequest, { type: 'start' }>,
	now = new Date(),
): Promise<{ projectId: string }> {
	const project = await prisma.project.create({
		data: { ...importedProjectFields(input, now), name: input.name, userId },
		select: { id: true },
	})
	await createLabels(prisma, project.id, [...new Set(input.labels)])
	return { projectId: project.id }
}

/**
 * Pivotal's average becomes the initial velocity, used until the project has finished iterations of its own. The project starts
 * on Pivotal's current iteration, so the weekday carries over and older accepts stay out of its velocity.
 */
export function importedProjectFields(
	input: Pick<Extract<ImportRequest, { type: 'start' }>, 'projectStart' | 'iterationLength' | 'velocity'>,
	now: Date,
): { createdAt: Date | undefined; iterationLength: number | undefined; velocity: number | undefined } {
	const iterationLength = input.iterationLength ?? undefined
	const pivotalStart = input.projectStart ? new Date(input.projectStart) : null
	const length = iterationLength ?? DEFAULT_ITERATION_LENGTH
	return {
		createdAt: pivotalStart
			? iterationStartDate(pivotalStart, length, iterationNumberAt(pivotalStart, length, now))
			: undefined,
		iterationLength,
		velocity: input.velocity ?? undefined,
	}
}

/** Board slot for an imported story, the way applyStoryState and acceptStory place a live one. */
export function placement(
	story: Pick<ImportStoryInput, 'state' | 'acceptedAt'>,
	calendar: { projectStart: Date; iterationLength: number },
	now: Date,
): { iteration: number | null; acceptedAt: Date | null } {
	if (story.state === 'unscheduled') return { iteration: null, acceptedAt: null }
	if (story.state !== 'accepted')
		return { iteration: iterationNumberAt(calendar.projectStart, calendar.iterationLength, now), acceptedAt: null }
	const acceptedAt = story.acceptedAt ? new Date(story.acceptedAt) : now
	return { iteration: iterationNumberAt(calendar.projectStart, calendar.iterationLength, acceptedAt), acceptedAt }
}

/** Inserts one chunk, numbering stories from the project's counter in the order given. */
export async function importStories(
	prisma: PrismaClient,
	userId: string,
	projectId: string,
	stories: ImportStoryInput[],
	now = new Date(),
): Promise<{ imported: number }> {
	const project = await prisma.project.findFirst({
		where: { id: projectId, userId },
		select: { createdAt: true, iterationLength: true },
	})
	if (!project) throw new ImportNotFoundError('Project not found')

	const existing = await prisma.label.findMany({ where: { projectId }, select: { name: true } })
	const known = new Set(existing.map(l => l.name))
	await createLabels(
		prisma,
		projectId,
		[...new Set(stories.flatMap(s => s.labels))].filter(name => !known.has(name)),
	)
	const [labels, first] = await Promise.all([
		prisma.label.findMany({ where: { projectId }, select: { id: true, name: true } }),
		reserveNumbers(prisma, projectId, stories.length),
	])
	const labelIds = new Map(labels.map(l => [l.name, l.id]))
	const calendar = { projectStart: project.createdAt, iterationLength: project.iterationLength }

	const storyRows: Prisma.StoryCreateManyInput[] = []
	const commentRows: Prisma.CommentCreateManyInput[] = []
	const labelRows: Prisma.StoryLabelCreateManyInput[] = []
	stories.forEach((story, i) => {
		const id = crypto.randomUUID()
		const createdAt = story.createdAt ? new Date(story.createdAt) : now
		const { iteration, acceptedAt } = placement(story, calendar, now)
		storyRows.push({
			id,
			number: first + i,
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
			createdAt,
			updatedAt: now,
		})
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
	})

	for (const rows of splitEvery(storyRows, STORY_ROWS_PER_INSERT)) await prisma.story.createMany({ data: rows })
	for (const rows of splitEvery(commentRows, COMMENT_ROWS_PER_INSERT)) await prisma.comment.createMany({ data: rows })
	for (const rows of splitEvery(labelRows, LABEL_ROWS_PER_INSERT)) await prisma.storyLabel.createMany({ data: rows })
	return { imported: stories.length }
}

/** Removes a half-imported project after a failed chunk. */
export async function abortImport(prisma: PrismaClient, userId: string, projectId: string): Promise<void> {
	await prisma.project.deleteMany({ where: { id: projectId, userId } })
}

async function createLabels(prisma: PrismaClient, projectId: string, names: string[]): Promise<void> {
	const rows = names.map(name => ({ projectId, name, color: defaultLabelColor(name) }))
	for (const chunk of splitEvery(rows, NEW_LABEL_ROWS_PER_INSERT)) await prisma.label.createMany({ data: chunk })
}

/** Takes `count` numbers off Project.nextStoryNumber, catching the counter up if rows were written around it. */
async function reserveNumbers(prisma: PrismaClient, projectId: string, count: number): Promise<number> {
	const [counter, newest] = await Promise.all([
		prisma.project.update({
			where: { id: projectId },
			data: { nextStoryNumber: { increment: count } },
			select: { nextStoryNumber: true },
		}),
		prisma.story.findFirst({ where: { projectId }, orderBy: { number: 'desc' }, select: { number: true } }),
	])
	const first = counter.nextStoryNumber - count
	if (!newest || newest.number < first) return first
	await prisma.project.update({ where: { id: projectId }, data: { nextStoryNumber: newest.number + 1 + count } })
	return newest.number + 1
}
