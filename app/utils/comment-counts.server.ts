import type { Prisma, PrismaClient } from '@prisma/client'
import { readChunks } from './id-chunks'

async function countComments(
	prisma: PrismaClient,
	storyIds: readonly string[],
	where: Prisma.CommentWhereInput,
): Promise<Map<string, number>> {
	const rows = await readChunks(storyIds, chunk =>
		prisma.comment.groupBy({ by: ['storyId'], where: { storyId: { in: chunk }, ...where }, _count: { id: true } }),
	)
	return new Map(rows.map(r => [r.storyId, r._count.id]))
}

/** Comments per story, by id; none is missing. Not a _count on the story, which counts every comment in the database. */
export function commentCounts(prisma: PrismaClient, storyIds: readonly string[]): Promise<Map<string, number>> {
	return countComments(prisma, storyIds, {})
}

/** The same, of just the comments commits and pull requests left. */
export function githubCommentCounts(prisma: PrismaClient, storyIds: readonly string[]): Promise<Map<string, number>> {
	return countComments(prisma, storyIds, { githubLogin: { not: null } })
}
