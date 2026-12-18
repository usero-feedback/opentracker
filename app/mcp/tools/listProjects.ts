import type { PrismaClient } from '@prisma/client'
import { isMemberRole } from '~/utils/board-access'
import { PROJECT_SELECT, serializeProject } from '../access'
import { defineTool } from '../types'

/** Story counts per state, by project id; a project with no stories is missing. */
export async function storiesByState(prisma: PrismaClient, projectIds: string[]): Promise<Map<string, Record<string, number>>> {
	// D1 caps a statement's bound values near 100, and Prisma doesn't split a groupBy
	const chunks = Array.from({ length: Math.ceil(projectIds.length / 90) }, (_, i) => projectIds.slice(i * 90, (i + 1) * 90))
	const counts = (
		await Promise.all(
			chunks.map(chunk =>
				prisma.story.groupBy({ by: ['projectId', 'state'], where: { projectId: { in: chunk } }, _count: { id: true } }),
			),
		)
	).flat()
	const byProject = new Map<string, Record<string, number>>()
	for (const row of counts) {
		const entry = byProject.get(row.projectId) ?? {}
		entry[row.state] = row._count.id
		byProject.set(row.projectId, entry)
	}
	return byProject
}

export const listProjects = defineTool({
	name: 'list_projects',
	description:
		"List the tracker projects this API key's user is a member of, newest first, with your role (owner, member or viewer), story counts per state, whether the board is public, and the board URL. Viewers can read but not change a project. Call this first to get a projectId for the other tools.",
	inputSchema: {},
	readOnly: true,
	handler: async (_args, ctx) => {
		const memberships = await ctx.prisma.projectMember.findMany({
			where: { userId: ctx.user.id },
			select: { role: true, project: { select: PROJECT_SELECT } },
			orderBy: { project: { createdAt: 'desc' } },
		})
		const counts = await storiesByState(
			ctx.prisma,
			memberships.map(m => m.project.id),
		)
		const projects = memberships.flatMap(m =>
			isMemberRole(m.role)
				? [{ ...serializeProject(ctx, m.project, m.role), storiesByState: counts.get(m.project.id) ?? {} }]
				: [],
		)
		return { ok: { projects, totalCount: projects.length } }
	},
})
