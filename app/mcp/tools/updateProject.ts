import { isPublicArg, PROJECT_SELECT, projectIdArg, projectNameArg, requireProjectAccess, serializeProject } from '../access'
import { defineTool } from '../types'
import { projectChanged, revokeViewersLater } from '~/live/notify.server'
import { projectVelocities } from '~/utils/velocity.server'

export const updateProject = defineTool({
	name: 'update_project',
	description:
		'Rename a project or make its board public or private. Project owners only. A public board can be viewed read-only by anyone with its URL; only its owners and members can change it. Returns the updated project.',
	inputSchema: {
		projectId: projectIdArg,
		name: projectNameArg.optional(),
		isPublic: isPublicArg.optional(),
	},
	readOnly: false,
	handler: async (args, ctx) => {
		if (args.name === undefined && args.isPublic === undefined) {
			return { error: 'Nothing to update: pass name, isPublic or both.' }
		}
		const access = await requireProjectAccess(ctx, args.projectId, 'manage')
		if (!access.ok) return { error: access.error }
		projectChanged(ctx.prisma, args.projectId, 'everything')
		const project = await ctx.prisma.project.update({
			where: { id: args.projectId },
			data: { name: args.name, isPublic: args.isPublic },
			select: PROJECT_SELECT,
		})
		if (args.isPublic === false) revokeViewersLater(ctx.context, args.projectId)
		const velocities = await projectVelocities(ctx.prisma, [project])
		return { ok: serializeProject(ctx, project, access.role, velocities.get(project.id)) }
	},
})
