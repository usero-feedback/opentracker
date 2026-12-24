import { z } from 'zod'
import { placeStory, type StoryPlace } from '~/utils/place-story.server'
import { agentDb, projectIdArg, requireProjectAccess, serializeStory, storyIdArg } from '../access'
import { defineTool } from '../types'

const ENDS = {
	backlog_top: { placement: 'top', column: 'current' },
	backlog_bottom: { placement: 'bottom', column: 'current' },
	icebox_top: { placement: 'top', column: 'icebox' },
	icebox_bottom: { placement: 'bottom', column: 'icebox' },
} as const satisfies Record<string, StoryPlace>

export const reorderStory = defineTool({
	name: 'reorder_story',
	description:
		'Change where a story stands on its board, as dragging it does: right before or after another story, or to the top or bottom of the backlog or icebox. Pass exactly one of beforeStoryId, afterStoryId or to. The order decides what next_story picks and when each release lands, so call get_plan afterwards to see the new dates. Placing an icebox story in the backlog schedules it (state unstarted); placing any story in the icebox makes it unscheduled. Started, finished, delivered and rejected stories always stand above unstarted ones, so each kind only moves among its own; past that edge a story stops at it and note says so. Accepted and closed stories cannot be moved. get_story then has the move in history, under the name of your API key. Returns the story with above and below, its neighbours on the board now (null at an end). To move a story to another project use move_story.',
	inputSchema: {
		projectId: projectIdArg,
		storyId: storyIdArg,
		beforeStoryId: storyIdArg
			.optional()
			.describe('Put it right above this story, in the backlog or icebox, wherever that one is.'),
		afterStoryId: storyIdArg
			.optional()
			.describe('Put it right below this story, in the backlog or icebox, wherever that one is.'),
		to: z
			.enum(['backlog_top', 'backlog_bottom', 'icebox_top', 'icebox_bottom'])
			.optional()
			.describe('One end of a list. backlog_top makes an unstarted story the next one up.'),
	},
	readOnly: false,
	handler: async ({ projectId, storyId, beforeStoryId, afterStoryId, to }, ctx) => {
		const access = await requireProjectAccess(ctx, projectId, 'write')
		if (!access.ok) return { error: access.error }
		const places: StoryPlace[] = []
		if (beforeStoryId !== undefined) places.push({ placement: 'before', storyId: beforeStoryId })
		if (afterStoryId !== undefined) places.push({ placement: 'after', storyId: afterStoryId })
		if (to !== undefined) places.push(ENDS[to])
		const [place] = places
		if (places.length !== 1) return { error: 'Pass exactly one of beforeStoryId, afterStoryId or to.' }
		if (beforeStoryId === storyId || afterStoryId === storyId)
			return { error: 'A story cannot go before or after itself. Pass another story.' }

		const db = agentDb(ctx, projectId)
		const placed = await placeStory(ctx.prisma, db, projectId, storyId, place)
		if (!placed.ok) return { error: placed.error }
		const ids = [placed.above, placed.below].flatMap(id => id ?? [])
		const [story, rows] = await Promise.all([
			db.getStoryById(storyId),
			ctx.prisma.story.findMany({ where: { id: { in: ids } }, select: { id: true, number: true, title: true, state: true } }),
		])
		if (!story) return { error: `Story ${storyId} disappeared during the move.` }
		const neighbour = (id: string | null) => rows.find(row => row.id === id) ?? null
		return {
			ok: {
				story: serializeStory(ctx, access.project, story, false),
				above: neighbour(placed.above),
				below: neighbour(placed.below),
				note: placed.exact
					? null
					: 'Not exactly where you asked. Work in progress stands above unstarted stories, or someone else moved a story at the same time; above and below say where it is.',
			},
		}
	},
})
