import type { PrismaClient } from '@prisma/client'
import { readChunks } from './id-chunks'

/** Comments per story, by id; none is missing. Not a _count on the story, which counts every comment in the database. */
export async function commentCounts(prisma: PrismaClient, storyIds: readonly string[]): Promise<Map<string, number>> {
	const rows = await readChunks(storyIds, chunk =>
		prisma.comment.groupBy({ by: ['storyId'], where: { storyId: { in: chunk } }, _count: { id: true } }),
	)
	return new Map(rows.map(r => [r.storyId, r._count.id]))
}
