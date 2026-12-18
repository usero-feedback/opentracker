import type { PrismaClient } from '@prisma/client'
import { z } from 'zod'
import { projectChanged } from '~/live/notify.server'
import { ownIfUnowned } from '~/utils/owners.server'
import { latestRejectionReason } from '~/utils/rejection'
import { applyStoryState } from '~/utils/story-state'
import { recordStoryEvents, type Actor } from '~/utils/story-events.server'
import { createTrackerDb, startStamp, stateChanges, type StoryState, type StoryType } from '~/utils/tracker-db.server'
import { agentActor, projectIdArg, requireProjectAccess, serializeStory } from '../access'
import type { McpContext } from '../types'
import { defineTool } from '../types'

// Rejected first: it needs rework before anything new is begun
const PICKABLE_STATES = ['rejected', 'unstarted'] as const satisfies readonly StoryState[]
const WORK_TYPES = ['feature', 'bug', 'chore'] as const satisfies readonly StoryType[]
const MAX_CLAIM_ATTEMPTS = 10

type WorkType = (typeof WORK_TYPES)[number]
export interface Candidate {
	id: string
	state: (typeof PICKABLE_STATES)[number]
	iteration: number | null
}

/** The next story in pick order, skipping ids another caller already claimed. */
export async function pickNext(
	prisma: PrismaClient,
	projectId: string,
	type: WorkType | undefined,
	skip: string[],
): Promise<Candidate | null> {
	// State alone decides the icebox; claiming repairs a missing iteration
	for (const state of PICKABLE_STATES) {
		const row = await prisma.story.findFirst({
			where: {
				projectId,
				state,
				type: type ?? { not: 'release' },
				blockedReason: null,
				id: { notIn: skip },
			},
			orderBy: [{ position: 'asc' }, { number: 'asc' }],
			select: { id: true, iteration: true },
		})
		if (row) return { id: row.id, state, iteration: row.iteration }
	}
	return null
}

/** Starts the story through applyStoryState, but only if it is still in the picked state; false when someone got there first. */
export async function claimStory(prisma: PrismaClient, projectId: string, candidate: Candidate, actor: Actor): Promise<boolean> {
	const db = createTrackerDb(prisma, projectId, { actor })
	let claimed = false
	const conditional: typeof db = {
		...db,
		async updateStoryFields(id, fields) {
			const now = new Date()
			const result = await prisma.story.updateMany({
				where: { id, projectId, state: candidate.state },
				data: { ...fields, acceptedAt: null, ...startStamp(fields.state, actor.keyId, now), updatedAt: now },
			})
			claimed = result.count > 0
			if (claimed) {
				projectChanged(prisma, projectId)
				// The where clause pinned the state it replaced
				await recordStoryEvents(
					prisma,
					actor,
					projectId,
					id,
					stateChanges({ state: candidate.state, priority: false }, { state: fields.state }),
				)
			}
			return claimed
		},
	}
	await applyStoryState(conditional, candidate.id, candidate, 'started')
	if (claimed) await ownIfUnowned(prisma, actor, projectId, candidate.id)
	return claimed
}

async function nothingToPickUp(ctx: McpContext, projectId: string, type: WorkType | undefined) {
	const groupsPromise = ctx.prisma.story.groupBy({
		by: ['state'],
		where: { projectId, type },
		_count: { _all: true },
	})
	// Work next_story would take if it weren't blocked
	const blockedPromise = ctx.prisma.story.count({
		where: { projectId, state: { in: [...PICKABLE_STATES] }, type: type ?? { not: 'release' }, blockedReason: { not: null } },
	})
	const [groups, blocked] = await Promise.all([groupsPromise, blockedPromise])
	const count = (state: StoryState) => groups.find(g => g.state === state)?._count._all ?? 0
	const counts = {
		started: count('started'),
		finished: count('finished'),
		delivered: count('delivered'),
		blocked,
		icebox: count('unscheduled'),
	}
	const scope = type === undefined ? '' : ` ${type}`
	const why =
		blocked > 0
			? `every rejected or unstarted${scope} story is blocked (${blocked}); update_story blockedReason null unblocks one.`
			: `no rejected or unstarted${scope} stories in the current iteration or backlog.`
	const icebox =
		counts.icebox > 0 ? ` ${counts.icebox} in the icebox; update_story state "unstarted" schedules one if it should be next.` : ''
	return { story: null, message: `Nothing to pick up: ${why}${icebox}`, counts }
}

export const nextStory = defineTool({
	name: 'next_story',
	description:
		'Pick up the next story to work on, for working the board in a loop: next_story, do the work, update_story state "finished", repeat. Takes rejected stories first (they need rework; rejectionReason is the reviewer\'s note when they left one), then the top unstarted story in board order (current iteration, then backlog). Never picks started, finished, delivered or accepted work, blocked stories, the icebox or releases. With start (default true) it moves the story to started under this API key\'s name, and parallel callers never get the same story. Returns the story with labels and comments newest first, and previousState. When nothing is left it returns story: null with a message and counts (including blocked), not an error.',
	inputSchema: {
		projectId: projectIdArg,
		start: z.boolean().default(true).describe('Mark the story started (claims it). false only peeks.'),
		type: z.enum(WORK_TYPES).optional().describe('Only pick stories of this type.'),
	},
	readOnly: false,
	handler: async (args, ctx) => {
		const access = await requireProjectAccess(ctx, args.projectId, args.start ? 'write' : 'read')
		if (!access.ok) return { error: access.error }
		const db = createTrackerDb(ctx.prisma, args.projectId)
		const lost: string[] = []
		for (let attempt = 0; attempt < MAX_CLAIM_ATTEMPTS; attempt++) {
			const candidate = await pickNext(ctx.prisma, args.projectId, args.type, lost)
			if (!candidate) return { ok: await nothingToPickUp(ctx, args.projectId, args.type) }
			if (args.start && !(await claimStory(ctx.prisma, args.projectId, candidate, agentActor(ctx)))) {
				lost.push(candidate.id)
				continue
			}
			const story = await db.getStoryById(candidate.id)
			if (!story) {
				lost.push(candidate.id)
				continue
			}
			const newestFirst = { ...story, comments: [...(story.comments ?? [])].reverse() }
			return {
				ok: {
					story: {
						...serializeStory(ctx, args.projectId, newestFirst, true),
						// Still the review note once claiming has moved it to started
						rejectionReason: candidate.state === 'rejected' ? latestRejectionReason(newestFirst.comments) : null,
					},
					previousState: candidate.state,
					started: args.start,
				},
			}
		}
		return { error: 'Other callers kept claiming the next stories first. Call next_story again.' }
	},
})
