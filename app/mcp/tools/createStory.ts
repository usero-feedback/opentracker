import { Prisma } from '@prisma/client'
import { z } from 'zod'
import { createTrackerDb, type Story } from '~/utils/tracker-db.server'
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
import { applyStoryState, CURRENT_ITERATION } from '../storyState'
import { defineTool } from '../types'

export const CREATE_ATTEMPTS = 6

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
			iteration: inIcebox ? null : CURRENT_ITERATION,
			labels: labels.labels,
			deadline: args.deadline ?? null,
		}

		const created = await createWithRetry(() => db.createStory({ ...data, id: crypto.randomUUID() }))
		await applyStoryState(db, created.id, created, args.state)
		const story = args.state === data.state ? created : await db.getStoryById(created.id)
		if (!story) return { error: `Story ${created.id} disappeared after create.` }
		return { ok: serializeStory(ctx, args.projectId, story, false) }
	},
})

/** Parallel creates can race for the next story number; the loser retries and gets a fresh one. */
export async function createWithRetry(create: () => Promise<Story>): Promise<Story> {
	for (let attempt = 1; ; attempt++) {
		try {
			return await create()
		} catch (error) {
			if (attempt >= CREATE_ATTEMPTS || !isUniqueViolation(error)) throw error
			// Jitter so racing callers stop colliding in lockstep.
			await new Promise(resolve => setTimeout(resolve, Math.random() * 40 * attempt))
		}
	}
}

export function isUniqueViolation(error: unknown): boolean {
	if (error instanceof Prisma.PrismaClientKnownRequestError) return error.code === 'P2002'
	return error instanceof Error && error.message.includes('UNIQUE constraint failed')
}
