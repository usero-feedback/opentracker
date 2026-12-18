import type { PrismaClient } from '@prisma/client'
import type { MemberRole } from './board-access'
import { readChunks } from './id-chunks'
import { groupStoriesIntoIterations } from './iteration-planning'
import { calendarStart, computeVelocity, iterationNumberAt, iterationStartDate, type IterationCalendar } from './iterations'
import { groupMyWorkByProject, type MyWorkGroup } from './my-work'
import { canOwnStories } from './owners'
import { CALENDAR_SELECT, countedPoints, projectCalendar } from './project-settings'
import { CURRENT_COLUMN_STATES } from './story-position'
import { getOwnedOpenStories, type Story, type StoryState } from './tracker-db.server'

type OwnedStory = Story & { projectId: string }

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
	/** Every story, accepted and icebox included */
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

/** The projects page's numbers, by project id, in four or five queries however many projects; the caller has checked access. */
export async function projectStats(
	prisma: PrismaClient,
	projects: readonly StatsProject[],
	now = new Date(),
): Promise<Map<string, ProjectStats>> {
	if (projects.length === 0) return new Map()
	const plans = projects.map((project): Plan => {
		const calendar = projectCalendar(project)
		const windowFrom = Math.max(1, iterationNumberAt(calendar, now) - project.velocityWindow)
		return { project, calendar, windowFrom, windowStart: iterationStartDate(calendar, windowFrom) }
	})
	const ids = projects.map(p => p.id)
	const earliest = new Date(Math.min(...plans.map(p => p.windowStart.getTime())))

	const [counts, open, dated, undated] = await Promise.all([
		// Not a _count on the project, which counts every project's stories in the database
		readChunks(ids, chunk =>
			prisma.story.groupBy({ by: ['projectId'], where: { projectId: { in: chunk } }, _count: { id: true } }),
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

	const totals = new Map(counts.map(c => [c.projectId, c._count.id]))
	const openBy = byProject(open)
	const acceptsBy = byProject([...dated, ...undated].map(s => ({ ...s, acceptedAt: s.acceptedAt ?? s.updatedAt })))
	const startedEarlier = await acceptedBeforeWindow(prisma, plans, acceptsBy)

	return new Map(
		plans.map(({ project, calendar }) => {
			const accepts = (acceptsBy.get(project.id) ?? []).map(s => ({ ...s, points: countedPoints(s, project) }))
			// Stands in for the accepts not loaded: velocity only asks whether there were any
			const earlier = startedEarlier.has(project.id) ? [{ points: 0, acceptedAt: calendarStart(calendar) }] : []
			const velocity =
				project.velocityOverride ??
				computeVelocity([...accepts, ...earlier], {
					calendar,
					now,
					initialVelocity: project.velocity,
					window: project.velocityWindow,
				})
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
				blocked: stories.filter(s => s.blockedReason !== null).length,
			}
			return [project.id, stats]
		}),
	)
}

/** My work on every project I can do work in, projects in the order given; viewers have none, as on the board. */
export async function myWorkAcross<P extends { id: string; role: MemberRole; estimateBugsAndChores: boolean }>(
	prisma: PrismaClient,
	userId: string,
	projects: readonly P[],
): Promise<Array<{ project: P; groups: MyWorkGroup<OwnedStory>[] }>> {
	const mine = new Map(projects.filter(p => canOwnStories(p.role)).map(p => [p.id, p]))
	const stories = await getOwnedOpenStories(prisma, userId, [...mine.keys()])
	const counted = stories.flatMap(story => {
		const project = mine.get(story.projectId)
		return project ? [{ ...story, points: countedPoints(story, project) }] : []
	})
	return groupMyWorkByProject([...mine.values()], counted, userId)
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
