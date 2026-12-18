import { z } from 'zod'
import { updateEpic as updateProjectEpic } from '~/utils/epics.server'
import { agentActor, projectIdArg, requireProjectAccess } from '../access'
import { epicDescriptionMcpArg, epicNameMcpArg, epicPositionArg, projectEpic } from '../epics'
import { defineTool } from '../types'

export const updateEpic = defineTool({
	name: 'update_epic',
	description:
		'Rename an epic, change its description or move it in priority order. Renaming renames its label on every story that has it, and fails if another label has that name. Returns the epic with its progress.',
	inputSchema: {
		projectId: projectIdArg,
		epicId: z.string().min(1).describe('The epic id. Get it from list_epics.'),
		name: epicNameMcpArg.optional(),
		description: epicDescriptionMcpArg.optional().describe('Markdown; an empty string clears it.'),
		position: epicPositionArg.optional(),
	},
	readOnly: false,
	handler: async (args, ctx) => {
		const { projectId, epicId, name, description, position } = args
		if (name === undefined && description === undefined && position === undefined) {
			return { error: 'Nothing to update: pass name, description or position.' }
		}
		const access = await requireProjectAccess(ctx, projectId, 'write')
		if (!access.ok) return { error: access.error }
		const changes = { name, description, rank: position }
		const result = await updateProjectEpic(ctx.prisma, projectId, epicId, changes, agentActor(ctx))
		if (!result.ok) {
			return {
				error: result.status === 404 ? `Epic ${epicId} not found in project ${projectId}. Call list_epics.` : result.error,
			}
		}
		const epic = await projectEpic(ctx, projectId, epicId)
		return epic ? { ok: epic } : { error: `Epic ${epicId} disappeared after update.` }
	},
})
