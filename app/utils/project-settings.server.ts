import type { PrismaClient } from '@prisma/client'
import { currentLength, replanCalendar, startWeekday } from './iterations'
import {
	CALENDAR_SELECT,
	ITERATION_WEEKS,
	pointScaleOf,
	pointsRefusal,
	projectCalendar,
	serializeSchedule,
	type EstimateRules,
	type ProjectSettings,
} from './project-settings'
import type { StoryType } from './tracker-db.server'

export async function loadEstimateRules(prisma: PrismaClient, projectId: string): Promise<EstimateRules> {
	const project = await prisma.project.findUniqueOrThrow({
		where: { id: projectId },
		select: { pointScale: true, estimateBugsAndChores: true },
	})
	return { pointScale: pointScaleOf(project.pointScale), estimateBugsAndChores: project.estimateBugsAndChores }
}

/** Why these points can't go on this story in this project; null for no estimate or a valid one. */
export async function checkPoints(
	prisma: PrismaClient,
	projectId: string,
	points: number | null | undefined,
	type: StoryType,
): Promise<string | null> {
	if (points === null || points === undefined) return null
	return pointsRefusal(points, type, await loadEstimateRules(prisma, projectId))
}

/** Saves the settings; a new length or start day re-plans from the current iteration on and leaves earlier ones as they were. */
export async function saveProjectSettings(
	prisma: PrismaClient,
	projectId: string,
	settings: ProjectSettings,
	now = new Date(),
): Promise<{ ok: true } | { ok: false; error: string }> {
	const project = await prisma.project.findUniqueOrThrow({ where: { id: projectId }, select: CALENDAR_SELECT })
	const calendar = projectCalendar(project)
	const length = currentLength(calendar)
	const weeks = ITERATION_WEEKS.map(w => w * 7)
	if (settings.iterationLength !== length && !weeks.includes(settings.iterationLength)) {
		return { ok: false, error: 'Iterations run 1, 2, 3 or 4 weeks.' }
	}
	const replan = settings.iterationLength !== length || settings.startWeekday !== startWeekday(calendar, now)
	const next = replan ? replanCalendar(calendar, now, settings.iterationLength, settings.startWeekday) : calendar
	await prisma.project.update({
		where: { id: projectId },
		data: {
			name: settings.name,
			iterationLength: currentLength(next),
			iterationSchedule: serializeSchedule(next),
			pointScale: settings.pointScale,
			velocity: settings.initialVelocity,
			velocityWindow: settings.velocityWindow,
			estimateBugsAndChores: settings.estimateBugsAndChores,
		},
	})
	return { ok: true }
}
