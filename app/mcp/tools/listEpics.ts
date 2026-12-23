import { projectIdArg, requireProjectAccess } from '../access'
import { projectEpics } from '../epics'
import { defineTool } from '../types'

export const listEpics = defineTool({
	name: 'list_epics',
	description:
		'The epics in a project, highest priority first, with progress. An epic is a label with a place in the Epics panel: every story carrying the label named like the epic is in it, so list its open stories with list_stories label = the epic name (accepted ones need state "accepted" too), and add a story by giving it that label. stories and points split into accepted, inProgress (started, finished, delivered, rejected) and unstarted (backlog and icebox); closed stories count in neither, so an epic with only those has no progress; unestimated counts stories left that still need points. projectedDate (YYYY-MM-DD) is when the last story planned in the current iteration or backlog should be done at the current velocity, null with none planned; icebox counts the stories it leaves out because they are not planned yet.',
	inputSchema: { projectId: projectIdArg },
	readOnly: true,
	handler: async (args, ctx) => {
		const access = await requireProjectAccess(ctx, args.projectId, 'read')
		if (!access.ok) return { error: access.error }
		const epics = await projectEpics(ctx, args.projectId)
		return { ok: { epics, totalCount: epics.length } }
	},
})
