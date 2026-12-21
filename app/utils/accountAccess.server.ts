import type { PrismaClient } from '@prisma/client'
import type { AppLoadContext } from 'react-router'
import { revokeUserLater } from '~/live/notify.server'

/** Written with every new password or address, so a reset link sent before it stops working. */
export const NO_RESET = { resetTokenHash: null, resetExpiresAt: null }

/** What could let an account's previous holder back in. Raise sessionVersion first, or a key made meanwhile survives. */
export async function revokeKeysAndInvites(prisma: PrismaClient, userId: string): Promise<void> {
	await Promise.all([
		prisma.apiKey.deleteMany({ where: { userId } }),
		// Else a second account of theirs could still join
		prisma.projectInvite.deleteMany({ where: { invitedByUserId: userId, acceptedAt: null } }),
	])
}

/** Closes every board this account has open, in any browser. */
export async function closeOpenBoards(prisma: PrismaClient, context: AppLoadContext, userId: string): Promise<void> {
	const boards = await prisma.projectMember.findMany({ where: { userId }, select: { projectId: true } })
	for (const { projectId } of boards) revokeUserLater(context, projectId, userId)
}
