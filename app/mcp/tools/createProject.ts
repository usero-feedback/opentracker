import { z } from 'zod'
import { isPublicArg, PROJECT_SELECT, projectNameArg, serializeProject } from '../access'
import { defineTool } from '../types'
import { ownerMembership } from '~/utils/members.server'

export const createProject = defineTool({
	name: 'create_project',
	description:
		"Create a project with this API key's user as its owner. Iterations start today. Private unless isPublic is true. Returns the project with its id and board URL.",
	inputSchema: {
		name: projectNameArg,
		iterationLengthDays: z.number().int().min(1).max(30).default(7).describe('Days per iteration, 1 to 30.'),
		velocity: z
			.number()
			.int()
			.min(1)
			.max(100)
			.default(10)
			.describe('Points per iteration used for planning until accepted stories give a real average.'),
		isPublic: isPublicArg.default(false),
	},
	readOnly: false,
	handler: async (args, ctx) => {
		const project = await ctx.prisma.project.create({
			data: {
				name: args.name,
				userId: ctx.user.id,
				iterationLength: args.iterationLengthDays,
				velocity: args.velocity,
				isPublic: args.isPublic,
				members: ownerMembership(ctx.user.id),
			},
			select: PROJECT_SELECT,
		})
		return { ok: serializeProject(ctx, project, 'owner', project.velocity) }
	},
})
