import type { PrismaClient } from '@prisma/client'
import { z } from 'zod'
import type { StoryBlocker } from '../blockers'
import { projectBlockers } from '../blockers.server'
import { EPIC_ORDER } from '../epics.server'
import { startWeekday } from '../iterations'
import { listMembers } from '../members.server'
import { exportFileName } from '../pivotal-import/export.server'
import { CALENDAR_SELECT, pointScaleOf, projectCalendar } from '../project-settings'
import { eventGitHubLogin } from '../story-events.server'
import { isStoryField } from '../story-fields'
import { withoutOldMoves } from '../story-moves'
import { isWaiting } from '../waiting'
import {
	EXPORT_FORMAT,
	EXPORT_VERSION,
	HISTORY_MAX,
	type ExportEpic,
	type ExportHistory,
	type ExportLabel,
	type ExportProject,
	type ExportStory,
	STORY_STATES,
	STORY_TYPES,
} from './format'

const StoryType = z.enum(STORY_TYPES)
// After a rollback a newer version's state would otherwise fail the whole export
const StoryState = z.enum(STORY_STATES).catch('unscheduled')

// Stories per page; each page is five or six single-table reads, so 20,000 stories stay near 200 queries
export const EXPORT_PAGE = 500

export const EXPORT_PROJECT_SELECT = {
	id: true,
	name: true,
	velocity: true,
	velocityOverride: true,
	pointScale: true,
	estimateBugsAndChores: true,
	velocityWindow: true,
	nextStoryNumber: true,
	isPublic: true,
	githubRepos: { where: { isPrivate: true }, orderBy: { url: 'asc' }, select: { url: true } },
	...CALENDAR_SELECT,
} as const

export type ExportProjectRow = Omit<
	ExportProject,
	'createdAt' | 'iterationSchedule' | 'startWeekday' | 'pointScale' | 'privateRepos'
> & {
	createdAt: Date
	iterationSchedule: string | null
	pointScale: string
	/** The private ones */
	githubRepos: Array<{ url: string }>
}

function exportProject(project: ExportProjectRow, now: Date): ExportProject {
	const calendar = projectCalendar(project)
	return {
		id: project.id,
		name: project.name,
		velocity: project.velocity,
		velocityOverride: project.velocityOverride,
		velocityWindow: project.velocityWindow,
		iterationLength: project.iterationLength,
		iterationSchedule:
			calendar.length === 1 ? null : calendar.map(s => ({ from: s.from, start: s.start.toISOString(), length: s.length })),
		startWeekday: startWeekday(calendar, now),
		pointScale: pointScaleOf(project.pointScale),
		estimateBugsAndChores: project.estimateBugsAndChores,
		nextStoryNumber: project.nextStoryNumber,
		isPublic: project.isPublic,
		privateRepos: project.githubRepos.map(repo => repo.url),
		createdAt: project.createdAt.toISOString(),
	}
}

function exportActor(event: {
	actorUserId: string | null
	actorKeyId: string | null
	actorLabel: string
}): Pick<ExportHistory, 'actor' | 'actorType'> {
	if (event.actorKeyId !== null) return { actor: event.actorLabel, actorType: 'agent' }
	if (event.actorUserId !== null) return { actor: event.actorLabel, actorType: 'person' }
	const login = eventGitHubLogin(event)
	return login === null ? { actor: event.actorLabel, actorType: 'import' } : { actor: login, actorType: 'github' }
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

/** One page of stories after `after`, with people, comments, labels and history, in number order. */
async function loadPage(
	prisma: PrismaClient,
	projectId: string,
	after: number,
	labelNames: Map<string, string>,
	memberEmails: Map<string, string>,
	blockers: ReadonlyMap<string, StoryBlocker[]>,
): Promise<ExportStory[]> {
	// Only people on the project now are named
	const emailOf = (userId: string | null) => (userId === null ? null : (memberEmails.get(userId) ?? null))
	const stories = await prisma.story.findMany({
		where: { projectId, number: { gt: after } },
		orderBy: { number: 'asc' },
		take: EXPORT_PAGE,
		select: {
			id: true,
			number: true,
			pivotalId: true,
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
			requestedById: true,
			startedByKeyId: true,
			createdAt: true,
			updatedAt: true,
			acceptedAt: true,
			finishedAt: true,
			startedAt: true,
		},
	})
	const last = stories.at(-1)
	if (!last) return []

	// Children by a range on the (projectId, number) index: one query each, however many stories the page holds
	const inPage = { story: { projectId, number: { gt: after, lte: last.number } } }
	const keyIds = [...new Set(stories.flatMap(s => (s.startedByKeyId === null ? [] : [s.startedByKeyId])))]
	const [storyLabels, owners, comments, events, keys] = await Promise.all([
		prisma.storyLabel.findMany({ where: inPage, select: { storyId: true, labelId: true } }),
		prisma.storyOwner.findMany({
			where: inPage,
			orderBy: [{ createdAt: 'asc' }, { userId: 'asc' }],
			select: { storyId: true, userId: true },
		}),
		prisma.comment.findMany({
			where: inPage,
			orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
			select: { id: true, storyId: true, content: true, authorId: true, githubLogin: true, createdAt: true },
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
	const ownersByStory = groupBy(owners, o => o.storyId)
	const commentsByStory = groupBy(comments, c => c.storyId)
	const eventsByStory = groupBy(events, e => e.storyId)

	return stories.map(story => ({
		id: story.id,
		number: story.number,
		pivotalId: story.pivotalId,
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
		blockedBy: (blockers.get(story.id) ?? []).map(b => b.number),
		proofUrl: story.proofUrl,
		requester: emailOf(story.requestedById),
		owners: (ownersByStory.get(story.id) ?? []).flatMap(o => {
			const email = emailOf(o.userId)
			return email === null ? [] : [email]
		}),
		startedBy: story.startedByKeyId === null ? null : (keyNames.get(story.startedByKeyId) ?? null),
		createdAt: story.createdAt.toISOString(),
		updatedAt: story.updatedAt.toISOString(),
		acceptedAt: story.acceptedAt?.toISOString() ?? null,
		finishedAt: isWaiting(story.state) ? (story.finishedAt?.toISOString() ?? null) : null,
		startedAt: story.startedAt?.toISOString() ?? null,
		comments: (commentsByStory.get(story.id) ?? []).map(c => ({
			id: c.id,
			author: emailOf(c.authorId),
			githubLogin: c.githubLogin,
			body: c.content,
			createdAt: c.createdAt.toISOString(),
		})),
		history: withoutOldMoves(eventsByStory.get(story.id) ?? [], HISTORY_MAX).flatMap((e): ExportHistory[] =>
			isStoryField(e.field)
				? [
						{
							at: e.createdAt.toISOString(),
							...exportActor(e),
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
	const [labelRows, members, blockers, epicRows] = await Promise.all([
		prisma.label.findMany({
			where: { projectId: project.id },
			orderBy: [{ name: 'asc' }, { id: 'asc' }],
			select: { id: true, name: true, color: true },
		}),
		listMembers(prisma, project.id),
		projectBlockers(prisma, [project.id]),
		prisma.epic.findMany({
			where: { projectId: project.id },
			orderBy: [...EPIC_ORDER],
			select: { id: true, labelId: true, description: true, createdAt: true },
		}),
	])
	const labels: ExportLabel[] = labelRows
	const labelNames = new Map(labelRows.map(l => [l.id, l.name]))
	const epics = epicRows.flatMap((epic): ExportEpic[] => {
		const label = labelNames.get(epic.labelId)
		return label === undefined
			? []
			: [{ id: epic.id, label, description: epic.description, createdAt: epic.createdAt.toISOString() }]
	})
	const header = {
		format: EXPORT_FORMAT,
		version: EXPORT_VERSION,
		exportedAt: now.toISOString(),
		project: exportProject(project, now),
		labels,
		epics,
	}
	const open = JSON.stringify(header)
	yield `${open.slice(0, -1)},"stories":[`

	const memberEmails = new Map(members.map(m => [m.userId, m.email]))
	let after = 0
	let first = true
	for (;;) {
		const page = await loadPage(prisma, project.id, after, labelNames, memberEmails, blockers)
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
