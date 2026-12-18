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

/** Saves the settings given; a new length or start day re-plans from the current iteration on and leaves earlier ones as they were. */
export async function saveProjectSettings(
	prisma: PrismaClient,
	projectId: string,
	settings: Partial<ProjectSettings>,
	now = new Date(),
): Promise<{ ok: true } | { ok: false; error: string }> {
	const project = await prisma.project.findUniqueOrThrow({ where: { id: projectId }, select: CALENDAR_SELECT })
	const calendar = projectCalendar(project)
	const saved = { length: currentLength(calendar), weekday: startWeekday(calendar, now) }
	const length = settings.iterationLength ?? saved.length
	const weekday = settings.startWeekday ?? saved.weekday
	const weeks = ITERATION_WEEKS.map(w => w * 7)
	if (length !== saved.length && !weeks.includes(length)) {
		return { ok: false, error: 'Iterations run 1, 2, 3 or 4 weeks.' }
	}
	const replanned = length !== saved.length || weekday !== saved.weekday ? replanCalendar(calendar, now, length, weekday) : null
	await prisma.project.update({
		where: { id: projectId },
		data: {
			name: settings.name,
			iterationLength: replanned ? currentLength(replanned) : undefined,
			iterationSchedule: replanned ? serializeSchedule(replanned) : undefined,
			pointScale: settings.pointScale,
			velocity: settings.initialVelocity,
			velocityWindow: settings.velocityWindow,
			estimateBugsAndChores: settings.estimateBugsAndChores,
		},
	})
	return { ok: true }
}
