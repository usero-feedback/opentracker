import { Prisma } from '@prisma/client'

export const CREATE_ATTEMPTS = 6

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

export function isUniqueViolation(error: unknown): boolean {
	if (error instanceof Prisma.PrismaClientKnownRequestError) return error.code === 'P2002'
	return error instanceof Error && error.message.includes('UNIQUE constraint failed')
}
