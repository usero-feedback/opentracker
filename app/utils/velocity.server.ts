import type { PrismaClient } from '@prisma/client'
import { readChunks } from './id-chunks'
import {
	calendarStart,
	computeVelocity,
	isOwnAccept,
	iterationNumberAt,
	iterationStartDate,
	type IterationCalendar,
} from './iterations'
import { CALENDAR_SELECT, countedPoints, projectCalendar } from './project-settings'

/** Select for everything velocity needs from a project. */
export const VELOCITY_PROJECT_SELECT = {
	id: true,
	velocity: true,
	velocityOverride: true,
	velocityWindow: true,
	estimateBugsAndChores: true,
	...CALENDAR_SELECT,
} as const

export interface VelocityProject {
	id: string
	velocity: number
	velocityOverride: number | null
	velocityWindow: number
	estimateBugsAndChores: boolean
	createdAt: Date
	iterationLength: number
	iterationSchedule: string | null
}

/** The velocity the board plans with: set by hand, else computed from the points accepted. */
export function boardVelocity(
	project: { velocity: number; velocityOverride: number | null; velocityWindow: number },
	accepted: ReadonlyArray<{ points: number | null; acceptedAt: Date }>,
	calendar: IterationCalendar,
	now: Date,
): { computed: number; velocity: number; measured: boolean } {
	const computed = computeVelocity(accepted, {
		calendar,
		now,
		initialVelocity: project.velocity,
		window: project.velocityWindow,
	})
	const current = iterationNumberAt(calendar, now)
	// Whether the report has a finished iteration to show. Accepts from before the project started are not its own
	const measured = accepted.some(s => isOwnAccept(s.acceptedAt, calendar) && iterationNumberAt(calendar, s.acceptedAt) < current)
	return { computed, velocity: project.velocityOverride ?? computed, measured }
}

interface Plan {
	project: VelocityProject
	calendar: IterationCalendar
	/** The first iteration velocity averages */
	windowFrom: number
	windowStart: Date
}

/**
 * Each project's velocity, with its accepts since the iterations that averages, the current one's included. The same numbers as
 * from every accepted story, in two or three queries.
 */
export async function recentAccepts(prisma: PrismaClient, projects: readonly VelocityProject[], now: Date) {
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
		return { project, calendar, accepts, ...boardVelocity(project, [...accepts, ...earlier], calendar, now) }
	})
}

/** Each project's velocity as its board and get_plan have it, by project id. */
export async function projectVelocities(
	prisma: PrismaClient,
	projects: readonly VelocityProject[],
	now = new Date(),
): Promise<Map<string, number>> {
	return new Map((await recentAccepts(prisma, projects, now)).map(({ project, velocity }) => [project.id, velocity]))
}

export function byProject<T extends { projectId: string }>(rows: readonly T[]): Map<string, T[]> {
	const groups = new Map<string, T[]>()
	for (const row of rows) {
		const group = groups.get(row.projectId)
		if (group) group.push(row)
		else groups.set(row.projectId, [row])
	}
	return groups
}

// Velocity averages fewer iterations while a project is young, so a window that starts quietly needs one more look back
async function acceptedBeforeWindow(
	prisma: PrismaClient,
	plans: readonly Plan[],
	acceptsBy: ReadonlyMap<string, ReadonlyArray<{ acceptedAt: Date }>>,
): Promise<ReadonlySet<string>> {
	const unsure = plans.filter(({ project, calendar, windowFrom }) => {
		const own = (acceptsBy.get(project.id) ?? []).filter(s => isOwnAccept(s.acceptedAt, calendar))
		return windowFrom > 1 && own.every(s => iterationNumberAt(calendar, s.acceptedAt) > windowFrom)
	})
	const rows = await readChunks(
		unsure,
		chunk =>
			// Through the project, so it stops at the first such story instead of reading them all
			prisma.project.findMany({
				where: {
					OR: chunk.map(({ project, calendar, windowStart }) => ({
						id: project.id,
						stories: { some: { state: 'accepted', acceptedAt: { gte: calendarStart(calendar), lt: windowStart } } },
					})),
				},
				select: { id: true },
			}),
		20,
	)
	return new Set(rows.map(r => r.id))
}
