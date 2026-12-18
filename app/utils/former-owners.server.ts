import type { Prisma, PrismaClient } from '@prisma/client'
import { MEMBER_ROLES } from './board-access'
import { canOwnStories } from './owners'
import { recordRemovals, type Actor } from './story-events.server'

const OWNING_ROLES = MEMBER_ROLES.filter(canOwnStories)

/** This project's owners and members; anyone else named on a story counts as nobody. */
export function canWorkIn(projectId: string): Prisma.ProjectMemberWhereInput {
	return { projectId, role: { in: OWNING_ROLES } }
}

/** A story owner who still works on the project. */
export function currentOwner(projectId: string): Prisma.StoryOwnerWhereInput {
	return { user: { memberships: { some: canWorkIn(projectId) } } }
}

// Marks owner rows a departure is about to delete and records itself
const LEAVING = new Date('9999-12-31T00:00:00Z')

// Keeps the history inserts under D1's 1000 queries a request; next_story ignores any owner left over
const MAX_DROPPED = 8000

/** Takes someone who left, or is now a viewer, off the project's unaccepted stories; logs a failure, as their access has already changed. */
export async function dropFormerOwner(prisma: PrismaClient, projectId: string, userId: string, actor: Actor): Promise<void> {
	try {
		// Claimed in one statement, so each story is recorded once whoever else changes its owners
		const claimed = await prisma.storyOwner.updateManyAndReturn({
			where: {
				userId,
				createdAt: { not: LEAVING },
				story: { projectId, state: { not: 'accepted' } },
				user: { memberships: { none: canWorkIn(projectId) } },
			},
			data: { createdAt: LEAVING },
			select: { storyId: true },
			limit: MAX_DROPPED,
		})
		await prisma.storyOwner.deleteMany({ where: { userId, createdAt: LEAVING } })
		if (claimed.length === 0) return
		const { email } = await prisma.user.findUniqueOrThrow({ where: { id: userId }, select: { email: true } })
		const storyIds = claimed.map(row => row.storyId)
		await recordRemovals(prisma, actor, projectId, storyIds, { field: 'owner', oldValue: email })
	} catch (error) {
		console.error(`dropFormerOwner failed (projectId=${projectId}):`, error)
	}
}

/** Takes one person off a story; true when this call did it, so only one of several at once records it. */
export async function takeOffStory(prisma: PrismaClient, storyId: string, userId: string): Promise<boolean> {
	const { count } = await prisma.storyOwner.deleteMany({ where: { storyId, userId, createdAt: { not: LEAVING } } })
	// A departure that failed halfway leaves its mark behind
	if (count === 0) await prisma.storyOwner.deleteMany({ where: { storyId, userId } })
	return count > 0
}
