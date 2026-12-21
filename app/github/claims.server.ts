import { Prisma, type PrismaClient } from '@prisma/client'

const ATTEMPTS = 5
/** Cloudflare cuts a delivery's work off 30 seconds after its answer, so nothing is still working on an unfinished claim this old. */
export const ABANDONED_MS = 60_000

/** A row with this key exists already. The error comes from Prisma, or straight from the D1 driver. */
export function isTaken(error: unknown): boolean {
	if (error instanceof Prisma.PrismaClientKnownRequestError) return error.code === 'P2002'
	return error instanceof Error && error.message.includes('UNIQUE constraint failed')
}

/** The refs this story hadn't heard about, now ours: a delivery arriving at the same moment gets none of them. At most 30 at once. */
async function claim(prisma: PrismaClient, storyId: string, refs: readonly string[], claimedAt: Date): Promise<string[]> {
	const wanted = { storyId, ref: { in: [...refs] } }
	// One statement, so of two deliveries only one gets each
	const abandoned = await prisma.storyGitHubRef.updateManyAndReturn({
		where: { ...wanted, doneAt: null, claimedAt: { lte: new Date(claimedAt.getTime() - ABANDONED_MS) } },
		data: { claimedAt },
		select: { ref: true },
	})
	const ours = abandoned.map(row => row.ref)
	for (let attempt = 1; ; attempt++) {
		const known = await prisma.storyGitHubRef.findMany({ where: wanted, select: { ref: true } })
		const taken = new Set(known.map(row => row.ref))
		const free = refs.filter(ref => !taken.has(ref))
		if (free.length === 0) return ours
		try {
			// One statement, so all of them or none
			await prisma.storyGitHubRef.createMany({ data: free.map(ref => ({ storyId, ref, claimedAt })) })
			return [...ours, ...free]
		} catch (error) {
			if (!isTaken(error) || attempt >= ATTEMPTS) throw error
		}
	}
}

/** Runs `act` once per ref however often it arrives. After a failure or a cut-off, sending the delivery again finishes the job. */
export async function oncePerRef(
	prisma: PrismaClient,
	storyId: string,
	refs: readonly string[],
	act: (fresh: ReadonlySet<string>) => Promise<void>,
	now = new Date(),
): Promise<void> {
	const fresh = await claim(prisma, storyId, refs, now)
	if (fresh.length === 0) return
	const ours = { storyId, ref: { in: fresh } }
	try {
		await act(new Set(fresh))
	} catch (error) {
		await prisma.storyGitHubRef.deleteMany({ where: ours })
		throw error
	}
	// The story has moved, so a failure here must not send anyone to redeliver it
	await prisma.storyGitHubRef
		.updateMany({ where: ours, data: { doneAt: new Date() } })
		.catch(error => console.error(`GitHub claim not marked done (storyId=${storyId}):`, error))
}
