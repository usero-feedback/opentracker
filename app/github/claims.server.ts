import { Prisma, type PrismaClient } from '@prisma/client'

const ATTEMPTS = 5

/** A row with this key exists already. The error comes from Prisma, or straight from the D1 driver. */
export function isTaken(error: unknown): boolean {
	if (error instanceof Prisma.PrismaClientKnownRequestError) return error.code === 'P2002'
	return error instanceof Error && error.message.includes('UNIQUE constraint failed')
}

/** The refs this story hadn't heard about, now ours: a delivery arriving at the same moment gets none of them. At most 30 at once. */
async function claim(prisma: PrismaClient, storyId: string, refs: readonly string[]): Promise<string[]> {
	for (let attempt = 1; ; attempt++) {
		const known = await prisma.storyGitHubRef.findMany({ where: { storyId, ref: { in: [...refs] } }, select: { ref: true } })
		const taken = new Set(known.map(row => row.ref))
		const free = refs.filter(ref => !taken.has(ref))
		if (free.length === 0) return []
		try {
			// One statement, so all of them or none
			await prisma.storyGitHubRef.createMany({ data: free.map(ref => ({ storyId, ref })) })
			return free
		} catch (error) {
			if (!isTaken(error) || attempt >= ATTEMPTS) throw error
		}
	}
}

/** Runs `act` once per ref however often it arrives. A failure gives the refs back, so sending the delivery again finishes the job. */
export async function oncePerRef(
	prisma: PrismaClient,
	storyId: string,
	refs: readonly string[],
	act: (fresh: ReadonlySet<string>) => Promise<void>,
): Promise<void> {
	const fresh = await claim(prisma, storyId, refs)
	if (fresh.length === 0) return
	try {
		await act(new Set(fresh))
	} catch (error) {
		await prisma.storyGitHubRef.deleteMany({ where: { storyId, ref: { in: fresh } } })
		throw error
	}
}
