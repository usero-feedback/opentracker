import type { PrismaClient } from '@prisma/client'

/** POSTs a project's webhooks may make in a clock hour, retries included. */
export const MAX_POSTS_PER_HOUR = 600
const HOUR_MS = 60 * 60 * 1000

export function hourOf(time: number): Date {
	return new Date(Math.floor(time / HOUR_MS) * HOUR_MS)
}

/** Counts `count` POSTs before they are made and returns how many this caller may make; 0 (and nothing counted) once the hour's are spent. */
export async function reservePosts(prisma: PrismaClient, projectId: string, count: number, hour: Date): Promise<number> {
	// One conditional update, so requests at the same time each see the others' reservations
	const reserve = () =>
		prisma.webhookUsage.updateManyAndReturn({
			where: { projectId, hour, posts: { lt: MAX_POSTS_PER_HOUR } },
			data: { posts: { increment: count } },
			select: { posts: true },
		})
	let [usage] = await reserve()
	if (!usage) {
		// The hour's first delivery, unless it is spent. The create fails when the row exists, which is fine.
		await prisma.webhookUsage.create({ data: { projectId, hour, posts: 0 } }).catch(() => {})
		await prisma.webhookUsage.updateMany({ where: { projectId, hour: { lt: hour } }, data: { hour, posts: 0 } })
		;[usage] = await reserve()
	}
	return usage ? MAX_POSTS_PER_HOUR - (usage.posts - count) : 0
}

/** Corrects a reservation to the POSTs made: up for retries, down for events that were not sent. */
export async function settlePosts(prisma: PrismaClient, projectId: string, difference: number, hour: Date): Promise<void> {
	if (difference === 0) return
	await prisma.webhookUsage.updateMany({ where: { projectId, hour }, data: { posts: { increment: difference } } })
}

/** True while the project has used up the current hour. */
export async function deliveriesPaused(prisma: PrismaClient, projectId: string, now: Date): Promise<boolean> {
	const usage = await prisma.webhookUsage.findUnique({ where: { projectId }, select: { hour: true, posts: true } })
	return usage !== null && usage.posts >= MAX_POSTS_PER_HOUR && usage.hour.getTime() === hourOf(now.getTime()).getTime()
}
