import type { PrismaClient } from '@prisma/client'
import { isMemberRole } from './board-access'
import { readChunks } from './id-chunks'
import { called, type Called } from './owners'
import { PERSON_SELECT } from './person-name'

/** What everyone on one project is told about the people in it. */
export interface Team {
	/** Someone on the project is called by the name they chose; anyone else by their email alone */
	call(user: { id: string; email: string }): Called
	/** The name chosen by whoever on the project has this email */
	chosenBy(email: string): string | null
}

/**
 * The one place a board, MCP, REST or webhook gets chosen names from. A story brings people along when it moves here, and people
 * leave: their name and full email are for the projects they are on, so read ids and emails elsewhere and ask this what to call them.
 */
export async function loadTeams(prisma: PrismaClient, projectIds: readonly string[]): Promise<(projectId: string) => Team> {
	const rows = await readChunks([...new Set(projectIds)], chunk =>
		prisma.projectMember.findMany({
			// Not filtered by name: D1 would then start from everyone with an account
			where: { projectId: { in: chunk } },
			select: { projectId: true, userId: true, role: true, user: { select: PERSON_SELECT } },
		}),
	)
	return projectId => {
		const named = rows.filter(row => row.projectId === projectId && isMemberRole(row.role))
		const byId = new Map(named.map(row => [row.userId, row.user.name]))
		const byEmail = new Map(named.map(row => [row.user.email, row.user.name]))
		return {
			call: ({ id, email }) => called({ email, name: byId.get(id) ?? null }),
			chosenBy: email => byEmail.get(email) ?? null,
		}
	}
}

export async function loadTeam(prisma: PrismaClient, projectId: string): Promise<Team> {
	return (await loadTeams(prisma, [projectId]))(projectId)
}
