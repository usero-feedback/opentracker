import { isMemberRole } from '~/utils/board-access'
import { PROJECT_SELECT, serializeProject } from '../access'
import { defineTool } from '../types'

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
		const ids = memberships.map(m => m.project.id)
		const counts =
			ids.length > 0
				? await ctx.prisma.story.groupBy({ by: ['projectId', 'state'], where: { projectId: { in: ids } }, _count: { id: true } })
				: []
		const byProject = new Map<string, Record<string, number>>()
		for (const row of counts) {
			const entry = byProject.get(row.projectId) ?? {}
			entry[row.state] = row._count.id
			byProject.set(row.projectId, entry)
		}
		const projects = memberships.flatMap(m =>
			isMemberRole(m.role)
				? [{ ...serializeProject(ctx, m.project, m.role), storiesByState: byProject.get(m.project.id) ?? {} }]
				: [],
		)
		return { ok: { projects, totalCount: projects.length } }
	},
})
