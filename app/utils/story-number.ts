import { Prisma, type PrismaClient } from '@prisma/client'

export const CREATE_ATTEMPTS = 6

/** Takes the project's next story number. Call inside createWithRetry: two callers can still race to the same number. */
export async function reserveStoryNumber(prisma: PrismaClient, projectId: string): Promise<number> {
	return reserveStoryNumbers(prisma, projectId, 1)
}

/** Takes `count` consecutive story numbers off the project's counter and returns the first. */
export async function reserveStoryNumbers(prisma: PrismaClient, projectId: string, count: number): Promise<number> {
	const [counter, newest] = await Promise.all([
		prisma.project.update({
			where: { id: projectId },
			data: { nextStoryNumber: { increment: count } },
			select: { nextStoryNumber: true },
		}),
		prisma.story.findFirst({ where: { projectId }, orderBy: { number: 'desc' }, select: { number: true } }),
	])
	const first = counter.nextStoryNumber - count
	if (!newest || newest.number < first) return first
	// Rows written around the counter (seed data, moved stories) leave it behind; catch it up
	await prisma.project.update({ where: { id: projectId }, data: { nextStoryNumber: newest.number + 1 + count } })
	return newest.number + 1
}

/** Parallel creates can race for the next story number; the loser retries and gets a fresh one. */
export async function createWithRetry<T>(create: () => Promise<T>): Promise<T> {
	for (let attempt = 1; ; attempt++) {
		try {
			return await create()
		} catch (error) {
			if (attempt >= CREATE_ATTEMPTS || !isUniqueViolation(error)) throw error
			// Jitter so racing callers stop colliding in lockstep.
			await new Promise(resolve => setTimeout(resolve, Math.random() * 40 * attempt))
		}
	}
}

// Only a story-number collision is worth a retry; a duplicate id would fail every attempt
export function isUniqueViolation(error: unknown): boolean {
	if (error instanceof Prisma.PrismaClientKnownRequestError) {
		const target = error.meta?.target
		return error.code === 'P2002' && Array.isArray(target) && target.includes('number')
	}
	return error instanceof Error && /UNIQUE constraint failed: .*\.number\b/.test(error.message)
}
