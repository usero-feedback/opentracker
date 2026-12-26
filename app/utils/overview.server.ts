import type { PrismaClient } from '@prisma/client'
import { isBlocked, sendClosedApart } from './blockers'
import { boardStory } from './board-story'
import { projectBlockers } from './blockers.server'
import type { MemberRole } from './board-access'
import { readChunks } from './id-chunks'
import { groupStoriesIntoIterations } from './iteration-planning'
import { iterationNumberAt, iterationStartDate } from './iterations'
import { groupByWorkState, myWorkCount, sumPoints, windowMyWork } from './my-work'
import { canOwnStories } from './owners'
import { countedPoints } from './project-settings'
import { CURRENT_COLUMN_STATES } from './story-position'
import { getListStories, type StoryState } from './tracker-db.server'
import { byProject, recentAccepts, type VelocityProject } from './velocity.server'

export { VELOCITY_PROJECT_SELECT as STATS_PROJECT_SELECT, type VelocityProject as StatsProject } from './velocity.server'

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

/** The projects page's numbers, by project id, in six or seven queries however many projects; the caller has checked access. */
export async function projectStats(
	prisma: PrismaClient,
	projects: readonly VelocityProject[],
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
				return story ? [{ ...sendClosedApart(boardStory(story)), points }] : []
			}),
		})),
	}))
}
