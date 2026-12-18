import { createEpic as createProjectEpic } from '~/utils/epics.server'
import { agentActor, projectIdArg, requireProjectAccess } from '../access'
import { epicDescriptionMcpArg, epicNameMcpArg, epicPositionArg, projectEpic } from '../epics'
import { defineTool } from '../types'

export const createEpic = defineTool({
	name: 'create_epic',
	description:
		'Create an epic. Its label is the one with this name (any case), created if missing, and stories already carrying that label are in the epic at once. Fails if that label is an epic already. Returns the epic with its progress.',
	inputSchema: {
		projectId: projectIdArg,
		name: epicNameMcpArg.describe('Epic and label name, e.g. "billing", no commas.'),
		description: epicDescriptionMcpArg.optional().describe('Markdown.'),
		position: epicPositionArg.optional().describe('Priority, 1 is the top. Omit for last.'),
	},
	readOnly: false,
	handler: async (args, ctx) => {
		const access = await requireProjectAccess(ctx, args.projectId, 'write')
		if (!access.ok) return { error: access.error }
		const input = { name: args.name, description: args.description, rank: args.position }
		const result = await createProjectEpic(ctx.prisma, args.projectId, input, agentActor(ctx))
		if (!result.ok) return { error: `${result.error} Call list_epics for its id and update_epic to change it.` }
		const epic = await projectEpic(ctx, args.projectId, result.epicId)
		return epic ? { ok: epic } : { error: `Epic ${result.epicId} disappeared after create.` }
	},
})
