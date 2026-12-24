import type { PrismaClient } from '@prisma/client'
import { epicProjections, planIterations, projectedDates, type EpicProjection } from './iteration-planning'
import { countedPoints } from './project-settings'
import { CURRENT_COLUMN_STATES, SETTLED_STATES } from './story-position'
import type { StoryState, StoryType } from './tracker-db.server'
import { recentAccepts, VELOCITY_PROJECT_SELECT } from './velocity.server'

/** What planIterations needs to split Current and Backlog as the board does. */
export async function loadPlan(prisma: PrismaClient, projectId: string) {
	const now = new Date()
	const [[{ project, calendar, accepts, velocity }], rows] = await Promise.all([
		// The project first, which costs a trip, to read only the accepts velocity and the current iteration count
		prisma.project
			.findUniqueOrThrow({ where: { id: projectId }, select: VELOCITY_PROJECT_SELECT })
			.then(project => recentAccepts(prisma, [project], now)),
		prisma.story.findMany({
			where: { projectId, state: { in: [...CURRENT_COLUMN_STATES] } },
			select: { id: true, number: true, position: true, type: true, state: true, points: true },
		}),
	])
	const stories = rows.map(row => ({
		id: row.id,
		number: row.number,
		position: row.position,
		type: row.type as StoryType,
		state: row.state as StoryState,
		points: countedPoints(row, project),
	}))
	return { stories, accepted: accepts, options: { velocity, calendar, now } }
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
