import type { LoaderFunctionArgs } from 'react-router'
import { PROJECT_SELECT, serializeProject } from '~/mcp/access'
import { storiesByState } from '~/mcp/tools/listProjects'
import { apiProjectRead } from '~/utils/api-read.server'
import { projectVelocities } from '~/utils/velocity.server'

export const loader = (args: LoaderFunctionArgs) =>
	apiProjectRead(args, 404, async (ctx, { project: { id }, role }) => {
		const [project, counts] = await Promise.all([
			ctx.prisma.project.findUnique({ where: { id }, select: PROJECT_SELECT }),
			storiesByState(ctx.prisma, [id]),
		])
		if (!project) return { error: 'Project not found' }
		const velocities = await projectVelocities(ctx.prisma, [project])
		return { ok: { ...serializeProject(ctx, project, role, velocities.get(id)), storiesByState: counts.get(id) ?? {} } }
	})
