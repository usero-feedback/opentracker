import type { PrismaClient } from '@prisma/client'
import { isMemberRole } from '~/utils/board-access'
import { readChunks } from '~/utils/id-chunks'
import { projectVelocities } from '~/utils/velocity.server'
import { PROJECT_SELECT, serializeProject } from '../access'
import { defineTool } from '../types'

/** Story counts per state, by project id; a project with no stories is missing. */
export async function storiesByState(prisma: PrismaClient, projectIds: string[]): Promise<Map<string, Record<string, number>>> {
	const counts = await readChunks(projectIds, chunk =>
		prisma.story.groupBy({ by: ['projectId', 'state'], where: { projectId: { in: chunk } }, _count: { id: true } }),
	)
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
		"List the tracker projects this API key's user is a member of, newest first, with your role (owner, member or viewer), story counts per state, whether the board is public, and the board URL. velocity is the points per iteration the board plans with now, as in get_plan; initialVelocity is what it started with, used until accepted stories give an average. Viewers can read but not change a project. Call this first to get a projectId for the other tools.",
	inputSchema: {},
	readOnly: true,
	handler: async (_args, ctx) => {
		const memberships = await ctx.prisma.projectMember.findMany({
			where: { userId: ctx.user.id },
			select: { role: true, project: { select: PROJECT_SELECT } },
			orderBy: { project: { createdAt: 'desc' } },
		})
		const [counts, velocities] = await Promise.all([
			storiesByState(
				ctx.prisma,
				memberships.map(m => m.project.id),
			),
			projectVelocities(
				ctx.prisma,
				memberships.map(m => m.project),
			),
		])
		const projects = memberships.flatMap(({ role, project }) =>
			isMemberRole(role)
				? [{ ...serializeProject(ctx, project, role, velocities.get(project.id)), storiesByState: counts.get(project.id) ?? {} }]
				: [],
		)
		return { ok: { projects, totalCount: projects.length } }
	},
})
