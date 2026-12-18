import type { PrismaClient } from '@prisma/client'
import { epicProjections, groupStoriesIntoIterations, projectedDates, type EpicProjection } from './iteration-planning'
import { acceptedPointsByIteration, computeVelocity, iterationNumberAt } from './iterations'
import { CALENDAR_SELECT, countedPoints, projectCalendar } from './project-settings'
import { CURRENT_COLUMN_STATES } from './story-position'
import { createTrackerDb, type StoryState } from './tracker-db.server'

/** Current and Backlog split into iterations as the board shows them. */
async function loadPlan(prisma: PrismaClient, projectId: string) {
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
	const computed = computeVelocity(accepted, {
		calendar,
		now,
		initialVelocity: project.velocity,
		window: project.velocityWindow,
	})
	const stories = rows.map(row => ({
		id: row.id,
		number: row.number,
		position: row.position,
		state: row.state as StoryState,
		points: countedPoints(row, project),
	}))
	return {
		stories,
		options: {
			velocity: project.velocityOverride ?? computed,
			calendar,
			now,
			acceptedPoints: acceptedPointsByIteration(accepted, calendar).get(iterationNumberAt(calendar, now)) ?? 0,
		},
	}
}

/** The projected date of every story in Current and Backlog, by id. */
export async function loadProjectedDates(prisma: PrismaClient, projectId: string): Promise<Map<string, Date>> {
	const { stories, options } = await loadPlan(prisma, projectId)
	return projectedDates(groupStoriesIntoIterations(stories, options))
}

/** The projections of the project's epics, by label id. */
export async function loadEpicProjections(prisma: PrismaClient, projectId: string): Promise<Map<string, EpicProjection>> {
	const epicLabel = { projectId, epic: { isNot: null } }
	const select = { storyId: true, labelId: true }
	const [{ stories, options }, planned, iced] = await Promise.all([
		loadPlan(prisma, projectId),
		prisma.storyLabel.findMany({ where: { label: epicLabel, story: { state: { in: [...CURRENT_COLUMN_STATES] } } }, select }),
		prisma.storyLabel.findMany({ where: { label: epicLabel, story: { state: 'unscheduled' } }, select }),
	])
	const labelsByStory = new Map<string, { id: string }[]>()
	for (const { storyId, labelId } of planned) {
		const labels = labelsByStory.get(storyId)
		if (labels) labels.push({ id: labelId })
		else labelsByStory.set(storyId, [{ id: labelId }])
	}
	const labelled = stories.map(story => ({ ...story, labels: labelsByStory.get(story.id) ?? [] }))
	return epicProjections(
		groupStoriesIntoIterations(labelled, options),
		iced.map(({ labelId }) => ({ labels: [{ id: labelId }] })),
	)
}

/** YYYY-MM-DD, like a deadline. */
export function projectedDay(date: Date | null | undefined): string | null {
	return date?.toISOString().slice(0, 10) ?? null
}
