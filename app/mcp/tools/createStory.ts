import { z } from 'zod'
import {
	agentDb,
	labelNamesArg,
	ownersArg,
	pointsArg,
	POINTS_HELP,
	projectIdArg,
	requesterArg,
	requireProjectAccess,
	resolveLabels,
	resolveOwnerArgs,
	resolveMemberArg,
	serializeStory,
	storyStateArg,
	storyTypeArg,
} from '../access'
import { deadlineArg } from '~/utils/deadline'
import { checkPoints } from '~/utils/project-settings.server'
import { applyStoryState } from '~/utils/story-state'
import { defineTool } from '../types'

export const createStory = defineTool({
	name: 'create_story',
	description:
		'Create a story. By default it lands in the icebox (state "unscheduled"), same as the REST API; pass state to file it straight into the current iteration as unstarted, started, finished or any later state but closed, placed as update_story would place it; started shows this API key\'s name on the card and, without owners, makes this key\'s user the owner. owners and requester take emails or "me"; the requester defaults to this key\'s user. Releases cannot carry points. Returns the story with its URL. Calls in parallel are safe.',
	inputSchema: {
		projectId: projectIdArg,
		title: z.string().trim().min(1).max(500),
		description: z.string().max(20_000).default('').describe('Markdown body. Empty string for none.'),
		type: storyTypeArg.default('feature'),
		points: pointsArg.optional().describe(`${POINTS_HELP} Omit for unestimated.`),
		labels: labelNamesArg.default([]),
		deadline: deadlineArg.optional().describe('YYYY-MM-DD, releases only.'),
		state: storyStateArg
			.exclude(['closed'])
			.default('unscheduled')
			.describe('Starting state. unscheduled = icebox; anything else goes into the current iteration.'),
		owners: ownersArg.optional(),
		requester: requesterArg
			.optional()
			.describe('Who asked for the story: email of anyone on the project, or "me". Defaults to this key\'s user.'),
	},
	readOnly: false,
	handler: async (args, ctx) => {
		const access = await requireProjectAccess(ctx, args.projectId, 'write')
		if (!access.ok) return { error: access.error }
		if (args.type === 'release' && args.points !== undefined)
			return { error: 'Releases cannot have points. Drop points or change the type.' }
		if (args.type !== 'release' && args.deadline !== undefined) return { error: 'Only releases can have a deadline.' }
		const pointsError = await checkPoints(ctx.prisma, args.projectId, args.points, args.type)
		if (pointsError) return { error: pointsError }

		const [labels, owners, requester] = await Promise.all([
			resolveLabels(ctx, args.projectId, args.labels),
			args.owners === undefined ? null : resolveOwnerArgs(ctx, args.projectId, null, args.owners),
			args.requester === undefined ? null : resolveMemberArg(ctx, args.projectId, args.requester),
		])
		if (!labels.ok) return { error: labels.error }
		if (owners && !owners.ok) return { error: owners.error }
		if (requester && !requester.ok) return { error: requester.error }

		const db = agentDb(ctx, args.projectId)
		const inIcebox = args.state === 'unscheduled'
		const data = {
			title: args.title,
			description: args.description,
			type: args.type,
			state: inIcebox ? ('unscheduled' as const) : ('unstarted' as const),
			points: args.points ?? null,
			priority: false,
			iteration: inIcebox ? null : await db.currentIteration(),
			labels: labels.labels,
			deadline: args.deadline ?? null,
		}

		const created = await db.createStory(data)
		if (owners) await db.setOwners(created.id, owners.owners)
		if (requester) await db.setRequester(created.id, requester.member)
		await applyStoryState(db, created.id, created, args.state)
		const unchanged = args.state === data.state && !owners && !requester
		const story = unchanged ? created : await db.getStoryById(created.id)
		if (!story) return { error: `Story ${created.id} disappeared after create.` }
		return { ok: serializeStory(ctx, access.project, story, false) }
	},
})
