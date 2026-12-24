import type { PrismaClient } from '@prisma/client'
import { epicProjections, planIterations, projectedDates, type EpicProjection } from './iteration-planning'
import { computeVelocity, type IterationCalendar } from './iterations'
import { CALENDAR_SELECT, countedPoints, projectCalendar } from './project-settings'
import { CURRENT_COLUMN_STATES, SETTLED_STATES } from './story-position'
import { createTrackerDb, type StoryState, type StoryType } from './tracker-db.server'

/** The velocity the board plans with: set by hand, else computed from the points accepted. */
export function boardVelocity(
	project: { velocity: number; velocityOverride: number | null; velocityWindow: number },
	accepted: ReadonlyArray<{ points: number | null; acceptedAt: Date }>,
	calendar: IterationCalendar,
	now: Date,
): { computed: number; velocity: number } {
	const computed = computeVelocity(accepted, {
		calendar,
		now,
		initialVelocity: project.velocity,
		window: project.velocityWindow,
	})
	return { computed, velocity: project.velocityOverride ?? computed }
}

/** What planIterations needs to split Current and Backlog as the board does. */
export async function loadPlan(prisma: PrismaClient, projectId: string) {
	const [project, rows, acceptedRows] = await Promise.all([
		prisma.project.findUniqueOrThrow({
			where: { id: projectId },
			select: {
				velocity: true,
				velocityOverride: true,
				velocityWindow: true,
				estimateBugsAndChores: true,
				...CALENDAR_SELECT,
			},
		}),
		prisma.story.findMany({
			where: { projectId, state: { in: [...CURRENT_COLUMN_STATES] } },
			select: { id: true, number: true, position: true, type: true, state: true, points: true },
		}),
		createTrackerDb(prisma, projectId).getAcceptedPoints(),
	])
	const now = new Date()
	const calendar = projectCalendar(project)
	const accepted = acceptedRows.map(row => ({ ...row, points: countedPoints(row, project) }))
	const stories = rows.map(row => ({
		id: row.id,
		number: row.number,
		position: row.position,
		type: row.type as StoryType,
		state: row.state as StoryState,
		points: countedPoints(row, project),
	}))
	return { stories, accepted, options: { velocity: boardVelocity(project, accepted, calendar, now).velocity, calendar, now } }
}

/** The projected date of every story in Current and Backlog, by id. */
export async function loadProjectedDates(prisma: PrismaClient, projectId: string): Promise<Map<string, Date>> {
	const { stories, accepted, options } = await loadPlan(prisma, projectId)
	return projectedDates(planIterations(stories, accepted, options))
}

/** The projections of the project's epics, by label id. */
export async function loadEpicProjections(prisma: PrismaClient, projectId: string): Promise<Map<string, EpicProjection>> {
	const [{ stories, accepted, options }, links] = await Promise.all([
		loadPlan(prisma, projectId),
		prisma.storyLabel.findMany({
			where: { label: { projectId, epic: { isNot: null } }, story: { state: { notIn: [...SETTLED_STATES] } } },
			select: { storyId: true, labelId: true },
		}),
	])
	const labelsByStory = new Map<string, { id: string }[]>()
	for (const { storyId, labelId } of links) {
		const labels = labelsByStory.get(storyId)
		if (labels) labels.push({ id: labelId })
		else labelsByStory.set(storyId, [{ id: labelId }])
	}
	const planned = stories.map(story => ({ ...story, labels: labelsByStory.get(story.id) ?? [] }))
	// What isn't planned, accepted or closed is in the icebox
	for (const { id } of stories) labelsByStory.delete(id)
	const icebox = [...labelsByStory.values()].map(labels => ({ labels }))
	return epicProjections(planIterations(planned, accepted, options), icebox)
}

/** YYYY-MM-DD, like a deadline. */
export function projectedDay(date: Date | null | undefined): string | null {
	return date?.toISOString().slice(0, 10) ?? null
}
