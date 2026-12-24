import type { PrismaClient } from '@prisma/client'
import { isBlocked, sendClosedApart } from './blockers'
import { projectBlockers } from './blockers.server'
import type { MemberRole } from './board-access'
import { readChunks } from './id-chunks'
import { groupStoriesIntoIterations } from './iteration-planning'
import { calendarStart, iterationNumberAt, iterationStartDate, type IterationCalendar } from './iterations'
import { groupByWorkState, myWorkCount, sumPoints, windowMyWork } from './my-work'
import { canOwnStories } from './owners'
import { CALENDAR_SELECT, countedPoints, projectCalendar } from './project-settings'
import { boardVelocity } from './projected-dates.server'
import { CURRENT_COLUMN_STATES } from './story-position'
import { taskProgress } from './tasks'
import { getListStories, type StoryState } from './tracker-db.server'

/** Select for everything projectStats needs from a project. */
export const STATS_PROJECT_SELECT = {
	id: true,
	velocity: true,
	velocityOverride: true,
	velocityWindow: true,
	estimateBugsAndChores: true,
	...CALENDAR_SELECT,
} as const

export interface StatsProject {
	id: string
	velocity: number
	velocityOverride: number | null
	velocityWindow: number
	estimateBugsAndChores: boolean
	createdAt: Date
	iterationLength: number
	iterationSchedule: string | null
}

export interface ProjectStats {
	/** Every story but the closed, accepted and icebox included */
	stories: number
	/** The board's velocity: set by hand, else the average */
	velocity: number
	/** Points accepted in the current iteration, and everything it holds, as its header on the board says */
	acceptedPoints: number
	plannedPoints: number
	delivered: number
	/** Blocked stories in the current iteration and backlog; nobody is waiting on the icebox */
	blocked: number
}

interface Plan {
	project: StatsProject
	calendar: IterationCalendar
	/** The first iteration velocity averages */
	windowFrom: number
	windowStart: Date
}

/** Each project's velocity as its board has it, with its accepts since the iterations that averages, in two or three queries. */
async function recentAccepts(prisma: PrismaClient, projects: readonly StatsProject[], now: Date) {
	if (projects.length === 0) return []
	const plans = projects.map((project): Plan => {
		const calendar = projectCalendar(project)
		const windowFrom = Math.max(1, iterationNumberAt(calendar, now) - project.velocityWindow)
		return { project, calendar, windowFrom, windowStart: iterationStartDate(calendar, windowFrom) }
	})
	const ids = projects.map(p => p.id)
	const earliest = new Date(Math.min(...plans.map(p => p.windowStart.getTime())))
	const [dated, undated] = await Promise.all([
		readChunks(ids, chunk =>
			prisma.story.findMany({
				where: { projectId: { in: chunk }, state: 'accepted', acceptedAt: { gte: earliest } },
				select: { projectId: true, type: true, points: true, acceptedAt: true, updatedAt: true },
			}),
		),
		// Old rows with no accept date count from their last change, as on the board
		readChunks(ids, chunk =>
			prisma.story.findMany({
				where: { projectId: { in: chunk }, state: 'accepted', acceptedAt: null },
				select: { projectId: true, type: true, points: true, acceptedAt: true, updatedAt: true },
			}),
		),
	])

	const acceptsBy = byProject([...dated, ...undated].map(s => ({ ...s, acceptedAt: s.acceptedAt ?? s.updatedAt })))
	const startedEarlier = await acceptedBeforeWindow(prisma, plans, acceptsBy)
	return plans.map(({ project, calendar }) => {
		const accepts = (acceptsBy.get(project.id) ?? []).map(s => ({ ...s, points: countedPoints(s, project) }))
		// Stands in for the accepts not loaded: velocity only asks whether there were any
		const earlier = startedEarlier.has(project.id) ? [{ points: 0, acceptedAt: calendarStart(calendar) }] : []
		return { project, calendar, accepts, velocity: boardVelocity(project, [...accepts, ...earlier], calendar, now).velocity }
	})
}

/** Each project's velocity as its board and get_plan have it, by project id. */
export async function projectVelocities(
	prisma: PrismaClient,
	projects: readonly StatsProject[],
	now = new Date(),
): Promise<Map<string, number>> {
	return new Map((await recentAccepts(prisma, projects, now)).map(({ project, velocity }) => [project.id, velocity]))
}

/** The projects page's numbers, by project id, in six or seven queries however many projects; the caller has checked access. */
export async function projectStats(
	prisma: PrismaClient,
	projects: readonly StatsProject[],
	now = new Date(),
): Promise<Map<string, ProjectStats>> {
	const ids = projects.map(p => p.id)
	const [recent, counts, open, blockers] = await Promise.all([
		recentAccepts(prisma, projects, now),
		// Not a _count on the project, which counts every project's stories in the database
		readChunks(ids, chunk =>
			prisma.story.groupBy({
				by: ['projectId'],
				where: { projectId: { in: chunk }, state: { not: 'closed' } },
				_count: { id: true },
			}),
		),
		readChunks(ids, chunk =>
			prisma.story.findMany({
				where: { projectId: { in: chunk }, state: { in: [...CURRENT_COLUMN_STATES] } },
				select: {
					id: true,
					number: true,
					projectId: true,
					type: true,
					state: true,
					points: true,
					position: true,
					blockedReason: true,
				},
			}),
		),
		projectBlockers(prisma, ids),
	])

	const totals = new Map(counts.map(c => [c.projectId, c._count.id]))
	const openBy = byProject(open)
	return new Map(
		recent.map(({ project, calendar, accepts, velocity }) => {
			const currentStart = iterationStartDate(calendar, iterationNumberAt(calendar, now))
			const acceptedPoints = accepts.reduce((sum, s) => (s.acceptedAt >= currentStart ? sum + (s.points ?? 0) : sum), 0)
			const stories = openBy.get(project.id) ?? []
			const iterations = groupStoriesIntoIterations(
				stories.map(s => ({ ...s, state: s.state as StoryState, points: countedPoints(s, project) })),
				{ velocity, calendar, acceptedPoints, now },
			)
			const stats: ProjectStats = {
				stories: totals.get(project.id) ?? 0,
				velocity,
				acceptedPoints,
				plannedPoints: iterations[0]?.totalPoints ?? 0,
				delivered: stories.filter(s => s.state === 'delivered').length,
				blocked: stories.filter(s => isBlocked({ ...s, blockers: blockers.get(s.id) })).length,
			}
			return [project.id, stats]
		}),
	)
}

export interface WorkProject {
	id: string
	name: string
	role: MemberRole
	estimateBugsAndChores: boolean
}

/**
 * Which stories are my work on every project I can do work in, projects in the order given; viewers have none, as on the board.
 * Only what puts them in order, so a page or the first few can then be loaded whole by id.
 */
export async function myWorkOrder<P extends WorkProject>(prisma: PrismaClient, userId: string, projects: readonly P[]) {
	const mine = projects.filter(p => canOwnStories(p.role))
	const rows = await readChunks(
		mine.map(p => p.id),
		chunk =>
			prisma.story.findMany({
				where: { projectId: { in: chunk }, state: { in: [...CURRENT_COLUMN_STATES] }, owners: { some: { userId } } },
				select: { id: true, number: true, projectId: true, state: true, position: true, type: true, points: true },
			}),
	)
	const rowsBy = byProject(rows)
	return mine.flatMap(project => {
		const groups = groupByWorkState(
			(rowsBy.get(project.id) ?? []).map(s => ({ ...s, state: s.state as StoryState, points: countedPoints(s, project) })),
		)
		return groups.length > 0 ? [{ project, groups }] : []
	})
}

/** Cards shown per project on the projects page; its board has the rest. */
export const WORK_PER_PROJECT = 25

/** My work for the projects page: each group's count and points, and cards for the first few stories in each project. */
export async function myWorkCards(prisma: PrismaClient, userId: string, projects: readonly WorkProject[]) {
	const work = (await myWorkOrder(prisma, userId, projects)).map(({ project, groups }) => ({
		project,
		count: myWorkCount(groups),
		...windowMyWork(groups, WORK_PER_PROJECT),
	}))
	const stories = await getListStories(
		prisma,
		work.flatMap(w => w.groups.flatMap(g => g.shown.map(s => s.id))),
	)
	return work.map(({ project, count, hidden, groups }) => ({
		project: { id: project.id, name: project.name },
		count,
		hidden,
		groups: groups.map(group => ({
			state: group.state,
			count: group.stories.length,
			points: sumPoints(group.stories),
			shown: group.shown.flatMap(({ id, points }) => {
				const story = stories.get(id)
				// The card shows a description only as its tasks
				return story ? [{ ...sendClosedApart(story), points, description: '', tasks: taskProgress(story.description) }] : []
			}),
		})),
	}))
}

function byProject<T extends { projectId: string }>(rows: readonly T[]): Map<string, T[]> {
	const groups = new Map<string, T[]>()
	for (const row of rows) {
		const group = groups.get(row.projectId)
		if (group) group.push(row)
		else groups.set(row.projectId, [row])
	}
	return groups
}

// Velocity averages fewer iterations while a project is young, so a quiet start to the window needs one more look back
async function acceptedBeforeWindow(
	prisma: PrismaClient,
	plans: readonly Plan[],
	acceptsBy: ReadonlyMap<string, ReadonlyArray<{ acceptedAt: Date }>>,
): Promise<ReadonlySet<string>> {
	const unsure = plans.filter(({ project, calendar, windowFrom }) => {
		const accepts = acceptsBy.get(project.id) ?? []
		return (
			project.velocityOverride === null &&
			windowFrom > 1 &&
			accepts.length > 0 &&
			accepts.every(s => iterationNumberAt(calendar, s.acceptedAt) > windowFrom)
		)
	})
	const rows = await readChunks(
		unsure,
		chunk =>
			prisma.story.groupBy({
				by: ['projectId'],
				where: {
					OR: chunk.map(({ project, calendar, windowStart }) => ({
						projectId: project.id,
						state: 'accepted',
						acceptedAt: { gte: calendarStart(calendar), lt: windowStart },
					})),
				},
				_count: { id: true },
			}),
		20,
	)
	return new Set(rows.map(r => r.projectId))
}
