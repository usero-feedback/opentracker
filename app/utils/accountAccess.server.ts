import type { PrismaClient } from '@prisma/client'
import type { AppLoadContext } from 'react-router'
import { revokeUser } from '~/live/notify.server'
import { errorToString } from '~/utils/errorToString'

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

/** Closes every board this account has open, in any browser. After the response: the reset is done by then, whatever happens here. */
export function closeOpenBoardsLater(prisma: PrismaClient, context: AppLoadContext, userId: string): void {
	const { ctx, env } = context.cloudflare
	const close = async () => {
		const boards = await prisma.projectMember.findMany({ where: { userId }, select: { projectId: true } })
		await Promise.all(boards.map(({ projectId }) => revokeUser(env, projectId, userId)))
	}
	ctx.waitUntil(close().catch(error => console.error(`Closing open boards failed (userId=${userId}):`, errorToString(error))))
}
