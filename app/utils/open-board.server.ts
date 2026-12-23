import type { PrismaClient } from '@prisma/client'
import type { AppLoadContext } from 'react-router'
import { boardAccess, type BoardAccess } from './board-access'
import { getPrisma } from './db.server'
import { claimedUserId, getUser, type UserSessionInfo } from './session.server'

/** `project` is null both when it is missing and when it is private to others, so ids can't be probed. */
export type OpenedBoard<P> = { prisma: PrismaClient; user: UserSessionInfo | null } & (
	| { project: P; access: BoardAccess }
	| { project: null; access: null }
)

/** Who is asking and what they may do on a board, in one wait on the database instead of one each for person, project and role. */
export async function openBoard<P extends { isPublic: boolean }>(
	request: Request,
	context: AppLoadContext,
	projectId: string,
	readProject: (prisma: PrismaClient) => PromiseLike<P | null>,
): Promise<OpenedBoard<P>> {
	const prisma = getPrisma({ context })
	const claimedId = await claimedUserId(request, context)
	const [user, member, project] = await Promise.all([
		getUser(request, context),
		claimedId === null
			? null
			: prisma.projectMember.findUnique({
					where: { projectId_userId: { projectId, userId: claimedId } },
					select: { role: true },
				}),
		readProject(prisma),
	])
	// The role was read for whoever the cookie names; it counts only once getUser says that session still stands
	const members = user && member ? [member] : []
	const access = boardAccess(project && { isPublic: project.isPublic, members })
	return project && access ? { prisma, user, project, access } : { prisma, user, project: null, access: null }
}
