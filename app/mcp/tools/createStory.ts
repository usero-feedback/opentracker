import { z } from 'zod'
import { createTrackerDb } from '~/utils/tracker-db.server'
import {
	labelNamesArg,
	pointsArg,
	projectIdArg,
	requireProjectAccess,
	resolveLabels,
	serializeStory,
	storyStateArg,
	storyTypeArg,
} from '../access'
import { applyStoryState } from '~/utils/story-state'
import { defineTool } from '../types'

export const createStory = defineTool({
	name: 'create_story',
	description:
		'Create a story. By default it lands in the icebox (state "unscheduled"), same as the REST API; pass state to file it straight into the current iteration as unstarted, started, finished or any later state, placed as update_story would place it. Releases cannot carry points. Returns the story with its URL. Calls in parallel are safe.',
	inputSchema: {
		projectId: projectIdArg,
		title: z.string().trim().min(1).max(500),
		description: z.string().max(20_000).default('').describe('Markdown body. Empty string for none.'),
		type: storyTypeArg.default('feature'),
		points: pointsArg.optional().describe('Estimate: 1, 2, 4 or 8. Omit for unestimated.'),
		labels: labelNamesArg.default([]),
		deadline: z
			.string()
			.regex(/^\d{4}-\d{2}-\d{2}$/)
			.optional()
			.describe('YYYY-MM-DD, releases only.'),
		state: storyStateArg
			.default('unscheduled')
			.describe('Starting state. unscheduled = icebox; anything else goes into the current iteration.'),
	},
	readOnly: false,
	handler: async (args, ctx) => {
		const access = await requireProjectAccess(ctx, args.projectId)
		if (!access.ok) return { error: access.error }
		if (args.type === 'release' && args.points !== undefined)
			return { error: 'Releases cannot have points. Drop points or change the type.' }
		if (args.type !== 'release' && args.deadline !== undefined) return { error: 'Only releases can have a deadline.' }

		const labels = await resolveLabels(ctx, args.projectId, args.labels)
		if (!labels.ok) return { error: labels.error }

		const db = createTrackerDb(ctx.prisma, args.projectId)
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
		await applyStoryState(db, created.id, created, args.state)
		const story = args.state === data.state ? created : await db.getStoryById(created.id)
		if (!story) return { error: `Story ${created.id} disappeared after create.` }
		return { ok: serializeStory(ctx, args.projectId, story, false) }
	},
})
