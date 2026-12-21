import type { PrismaClient } from '@prisma/client'
import { githubCommentCounts } from '~/utils/comment-counts.server'
import { privateProofHider } from './repos.server'

/** These stories as a public board's visitors see them: no link into a private repository, and one mention on GitHub however many there are. */
export async function visitorView(
	prisma: PrismaClient,
	projectId: string,
	stories: ReadonlyArray<{ id: string; commentCount: number }>,
) {
	const several = [...new Set(stories.filter(story => story.commentCount > 1).map(story => story.id))]
	const [hidePrivateProof, mentions] = await Promise.all([
		privateProofHider(prisma, projectId),
		githubCommentCounts(prisma, several),
	])
	return <T extends { id: string; proofUrl: string | null; commentCount: number }>(story: T): T => {
		const repeats = Math.max(0, (mentions.get(story.id) ?? 0) - 1)
		return { ...hidePrivateProof(story), commentCount: story.commentCount - repeats }
	}
}

/** The comments a visitor sees: everyone's own, and only the first that GitHub left. */
export function visitorComments<T extends { githubLogin: string | null }>(comments: readonly T[]): T[] {
	const first = comments.find(comment => comment.githubLogin !== null)
	return comments.filter(comment => comment.githubLogin === null || comment === first)
}
