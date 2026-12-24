import { agentActor, projectIdArg, requireProjectAccess, serializeStory, storyIdArg } from '../access'
import { moveStory as moveStoryBetweenProjects } from '~/utils/move-story.server'
import { defineTool } from '../types'

export const moveStory = defineTool({
	name: 'move_story',
	description:
		'Move a story, with its comments and labels, to another project. To change its place on its own board use reorder_story. You must be an owner or member of both. It gets the next story number in the target, so its URL changes; the id stays. Labels are matched by name in the target and created there if missing. Placement: unscheduled and unstarted stories land in the icebox; started, finished, delivered and rejected keep their state in the current iteration; accepted stays accepted in Done with its acceptance date; closed stays closed. Points move as they are, even when the target uses another point scale; update_story re-estimates on it. Owners who are not owners or members of the target are dropped. Returns the moved story.',
	inputSchema: {
		projectId: projectIdArg.describe('The project the story is in now. Get it from list_projects.'),
		storyId: storyIdArg,
		toProjectId: projectIdArg.describe('The project to move it to. Get it from list_projects.'),
	},
	readOnly: false,
	handler: async (args, ctx) => {
		if (args.projectId === args.toProjectId)
			return { error: 'The story is already in that project. Pass a different toProjectId.' }
		const [from, to] = await Promise.all([
			requireProjectAccess(ctx, args.projectId, 'write'),
			requireProjectAccess(ctx, args.toProjectId, 'write'),
		])
		if (!from.ok) return { error: from.error }
		if (!to.ok) return { error: to.error }
		const story = await moveStoryBetweenProjects(ctx.prisma, args.storyId, args.projectId, args.toProjectId, agentActor(ctx))
		if (!story) return { error: `Story ${args.storyId} not found in project ${args.projectId}.` }
		return { ok: serializeStory(ctx, to.project, story, false) }
	},
})
