import type { PrismaClient } from '@prisma/client'
import { z } from 'zod'
import { exportFileName } from '../pivotal-import/export.server'
import { isStoryField } from '../story-fields'
import {
	type ActorType,
	EXPORT_FORMAT,
	EXPORT_VERSION,
	type ExportHistory,
	type ExportLabel,
	type ExportProject,
	type ExportStory,
	STORY_STATES,
	STORY_TYPES,
} from './format'

const StoryType = z.enum(STORY_TYPES)
const StoryState = z.enum(STORY_STATES)

// Stories per page; each page is four or five single-table reads, so 20,000 stories stay near 200 queries
export const EXPORT_PAGE = 500

export const EXPORT_PROJECT_SELECT = {
	id: true,
	name: true,
	velocity: true,
	velocityOverride: true,
	iterationLength: true,
	nextStoryNumber: true,
	isPublic: true,
	createdAt: true,
} as const

export type ExportProjectRow = Omit<ExportProject, 'createdAt'> & { createdAt: Date }

export function actorTypeOf(event: { actorUserId: string | null; actorKeyId: string | null }): ActorType {
	if (event.actorKeyId !== null) return 'agent'
	return event.actorUserId === null ? 'import' : 'person'
}

function groupBy<T>(rows: T[], key: (row: T) => string): Map<string, T[]> {
	const groups = new Map<string, T[]>()
	for (const row of rows) {
		const k = key(row)
		const group = groups.get(k)
		if (group) group.push(row)
		else groups.set(k, [row])
	}
	return groups
}

/** One page of stories after `after`, with comments, labels and history, in number order. */
async function loadPage(
	prisma: PrismaClient,
	projectId: string,
	after: number,
	labelNames: Map<string, string>,
): Promise<ExportStory[]> {
	const stories = await prisma.story.findMany({
		where: { projectId, number: { gt: after } },
		orderBy: { number: 'asc' },
		take: EXPORT_PAGE,
		select: {
			id: true,
			number: true,
			type: true,
			title: true,
			description: true,
			state: true,
			points: true,
			priority: true,
			iteration: true,
			position: true,
			deadline: true,
			blockedReason: true,
			proofUrl: true,
			startedByKeyId: true,
			createdAt: true,
			updatedAt: true,
			acceptedAt: true,
			startedAt: true,
		},
	})
	const last = stories.at(-1)
	if (!last) return []

	// Children by a range on the (projectId, number) index: one query each, however many stories the page holds
	const inPage = { story: { projectId, number: { gt: after, lte: last.number } } }
	const keyIds = [...new Set(stories.flatMap(s => (s.startedByKeyId === null ? [] : [s.startedByKeyId])))]
	const [storyLabels, comments, events, keys] = await Promise.all([
		prisma.storyLabel.findMany({ where: inPage, select: { storyId: true, labelId: true } }),
		prisma.comment.findMany({
			where: inPage,
			orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
			select: { id: true, storyId: true, content: true, createdAt: true },
		}),
		prisma.storyEvent.findMany({
			where: inPage,
			orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
			select: {
				storyId: true,
				actorUserId: true,
				actorKeyId: true,
				actorLabel: true,
				field: true,
				oldValue: true,
				newValue: true,
				createdAt: true,
			},
		}),
		keyIds.length === 0
			? Promise.resolve([])
			: prisma.apiKey.findMany({ where: { id: { in: keyIds } }, select: { id: true, name: true } }),
	])
	const keyNames = new Map(keys.map(k => [k.id, k.name]))
	const labelsByStory = groupBy(storyLabels, l => l.storyId)
	const commentsByStory = groupBy(comments, c => c.storyId)
	const eventsByStory = groupBy(events, e => e.storyId)

	return stories.map(story => ({
		id: story.id,
		number: story.number,
		type: StoryType.parse(story.type),
		title: story.title,
		description: story.description,
		state: StoryState.parse(story.state),
		points: story.points,
		priority: story.priority,
		iteration: story.iteration,
		position: story.position,
		labels: (labelsByStory.get(story.id) ?? [])
			.flatMap(l => {
				const name = labelNames.get(l.labelId)
				return name === undefined ? [] : [name]
			})
			.sort(),
		deadline: story.deadline,
		blockedReason: story.blockedReason,
		proofUrl: story.proofUrl,
		requester: null,
		startedBy: story.startedByKeyId === null ? null : (keyNames.get(story.startedByKeyId) ?? null),
		createdAt: story.createdAt.toISOString(),
		updatedAt: story.updatedAt.toISOString(),
		acceptedAt: story.acceptedAt?.toISOString() ?? null,
		startedAt: story.startedAt?.toISOString() ?? null,
		comments: (commentsByStory.get(story.id) ?? []).map(c => ({
			id: c.id,
			author: null,
			body: c.content,
			createdAt: c.createdAt.toISOString(),
		})),
		history: (eventsByStory.get(story.id) ?? []).flatMap((e): ExportHistory[] =>
			isStoryField(e.field)
				? [
						{
							at: e.createdAt.toISOString(),
							actor: e.actorLabel,
							actorType: actorTypeOf(e),
							field: e.field,
							from: e.oldValue,
							to: e.newValue,
						},
					]
				: [],
		),
	}))
}

/** The export as text pieces: a header line, then one line per story, so memory holds one page at a time. */
export async function* projectExportPieces(
	prisma: PrismaClient,
	project: ExportProjectRow,
	now = new Date(),
): AsyncGenerator<string> {
	const labelRows = await prisma.label.findMany({
		where: { projectId: project.id },
		orderBy: [{ name: 'asc' }, { id: 'asc' }],
		select: { id: true, name: true, color: true },
	})
	const labels: ExportLabel[] = labelRows
	const header = {
		format: EXPORT_FORMAT,
		version: EXPORT_VERSION,
		exportedAt: now.toISOString(),
		project: {
			id: project.id,
			name: project.name,
			velocity: project.velocity,
			velocityOverride: project.velocityOverride,
			iterationLength: project.iterationLength,
			nextStoryNumber: project.nextStoryNumber,
			isPublic: project.isPublic,
			createdAt: project.createdAt.toISOString(),
		},
		labels,
	}
	const open = JSON.stringify(header)
	yield `${open.slice(0, -1)},"stories":[`

	const labelNames = new Map(labelRows.map(l => [l.id, l.name]))
	let after = 0
	let first = true
	for (;;) {
		const page = await loadPage(prisma, project.id, after, labelNames)
		const last = page.at(-1)
		if (!last) break
		yield page.map((story, i) => `${first && i === 0 ? '' : ','}\n${JSON.stringify(story)}`).join('')
		first = false
		after = last.number
		if (page.length < EXPORT_PAGE) break
	}
	yield '\n]}\n'
}

export function projectExportStream(
	prisma: PrismaClient,
	project: ExportProjectRow,
	now = new Date(),
): ReadableStream<Uint8Array> {
	const pieces = projectExportPieces(prisma, project, now)
	const encoder = new TextEncoder()
	return new ReadableStream<Uint8Array>({
		async pull(controller) {
			const next = await pieces.next()
			if (next.done) controller.close()
			else controller.enqueue(encoder.encode(next.value))
		},
		async cancel() {
			await pieces.return(undefined)
		},
	})
}

/** "My project" becomes "My_project_20261217_0930.json". */
export function exportJsonFileName(projectName: string, now: Date): string {
	return exportFileName(projectName, now).replace(/\.csv$/, '.json')
}
