import type { PrismaClient } from '@prisma/client'

/** POSTs a project's webhooks may make in a clock hour, retries included. */
export const MAX_POSTS_PER_HOUR = 600
const HOUR_MS = 60 * 60 * 1000

export function hourOf(time: number): Date {
	return new Date(Math.floor(time / HOUR_MS) * HOUR_MS)
}

/** Counts `count` POSTs before they are made and returns how many of them may be; 0 (and nothing counted) once the hour's are spent. */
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
		// The hour's first delivery, unless it is spent. With an empty update Prisma reads then inserts, which can race.
		await prisma.webhookUsage.upsert({ where: { projectId }, create: { projectId, hour, posts: 0 }, update: { projectId } })
		await prisma.webhookUsage.updateMany({ where: { projectId, hour: { lt: hour } }, data: { hour, posts: 0 } })
		;[usage] = await reserve()
	}
	return usage ? Math.min(count, MAX_POSTS_PER_HOUR - (usage.posts - count)) : 0
}

/** Gives back reserved POSTs that were never made. */
export async function releasePosts(prisma: PrismaClient, projectId: string, count: number, hour: Date): Promise<void> {
	if (count === 0) return
	await prisma.webhookUsage.updateMany({ where: { projectId, hour }, data: { posts: { decrement: count } } })
}

/** True while the project has used up the current hour. */
export async function deliveriesPaused(prisma: PrismaClient, projectId: string, now: Date): Promise<boolean> {
	const usage = await prisma.webhookUsage.findUnique({ where: { projectId }, select: { hour: true, posts: true } })
	return usage !== null && usage.posts >= MAX_POSTS_PER_HOUR && usage.hour.getTime() === hourOf(now.getTime()).getTime()
}
