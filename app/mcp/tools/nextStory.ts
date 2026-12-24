import type { Prisma, PrismaClient } from '@prisma/client'
import { z } from 'zod'
import { projectChanged } from '~/live/notify.server'
import { openBlockers } from '~/utils/blockers'
import { notBlocked, openBlocker, storyBlockers } from '~/utils/blockers.server'
import { currentOwner } from '~/utils/former-owners.server'
import { readChunks } from '~/utils/id-chunks'
import { ownIfUnowned } from '~/utils/owners.server'
import { latestRejectionReason } from '~/utils/rejection'
import { applyStoryState } from '~/utils/story-state'
import { recordStoryEvents, type Actor } from '~/utils/story-events.server'
import { createTrackerDb, startStamp, stateChanges, type StoryState, type StoryType } from '~/utils/tracker-db.server'
import { sealedMoves } from '~/utils/undo'
import { agentActor, projectIdArg, requireProjectAccess, serializeStory } from '../access'
import type { McpContext } from '../types'
import { defineTool } from '../types'

// Rejected first: it needs rework before anything new is begun
const PICKABLE_STATES = ['rejected', 'unstarted'] as const satisfies readonly StoryState[]
const WORK_TYPES = ['feature', 'bug', 'chore'] as const satisfies readonly StoryType[]
// A caller loses at most once to each caller racing it, so this is how many agents can start together without an error
const MAX_CLAIM_ATTEMPTS = 25
// Waiting stories named in an answer
const MAX_SKIPPED = 5

type WorkType = (typeof WORK_TYPES)[number]
export interface Candidate {
	id: string
	state: (typeof PICKABLE_STATES)[number]
	iteration: number | null
	position: number
	number: number
}

/** Stories nobody on the project owns, or this person does; a teammate's name on a story keeps agents off it, a former one's doesn't. */
const takeableBy = (projectId: string, userId: string | null): Prisma.StoryWhereInput => ({
	OR: [{ owners: { none: currentOwner(projectId) } }, { owners: { some: { userId: userId ?? '' } } }],
})

/** The next story in pick order for this user, skipping ids another caller already claimed. */
export async function pickNext(
	prisma: PrismaClient,
	projectId: string,
	userId: string,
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
				...notBlocked(projectId),
				id: { notIn: skip },
				...takeableBy(projectId, userId),
			},
			orderBy: [{ position: 'asc' }, { number: 'asc' }],
			select: { id: true, iteration: true, position: true, number: true },
		})
		if (row) return { ...row, state }
	}
	return null
}

/** Starts the story through applyStoryState, but only if it is still in the picked state, not blocked and not someone else's; false when someone got there first. */
export async function claimStory(prisma: PrismaClient, projectId: string, candidate: Candidate, actor: Actor): Promise<boolean> {
	const db = createTrackerDb(prisma, projectId, { actor })
	let claimed = false
	const conditional: typeof db = {
		...db,
		async updateStoryFields(id, fields) {
			const now = new Date()
			const result = await prisma.story.updateMany({
				where: { id, projectId, state: candidate.state, ...notBlocked(projectId), ...takeableBy(projectId, actor.userId) },
				data: {
					...fields,
					acceptedAt: null,
					finishedAt: null,
					recentMoves: sealedMoves(),
					...startStamp(fields.state, actor.keyId, now),
					updatedAt: now,
				},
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

interface WaitingStory {
	id: string
	number: number
	title: string
	state: string
	position: number
	blockedReason: string | null
}

const pickRank = (state: string) => (state === 'rejected' ? 0 : 1)
const comparePick = (a: Omit<Candidate, 'iteration'> | WaitingStory, b: Omit<Candidate, 'iteration'> | WaitingStory) =>
	pickRank(a.state) - pickRank(b.state) || a.position - b.position || a.number - b.number

/** The stories next_story would take if they didn't wait for others, in pick order. Reads the blockers first, so it costs little without any. */
async function waitingStories(
	prisma: PrismaClient,
	projectId: string,
	userId: string,
	type: WorkType | undefined,
): Promise<WaitingStory[]> {
	const open = await prisma.storyBlocker.findMany({ where: openBlocker(projectId), select: { storyId: true } })
	const stories = await readChunks(
		[...new Set(open.map(b => b.storyId))],
		chunk =>
			prisma.story.findMany({
				// By id alone: with the project or state here too, SQLite walks the whole project instead
				where: { id: { in: chunk }, ...takeableBy(projectId, userId) },
				select: {
					id: true,
					number: true,
					title: true,
					state: true,
					position: true,
					blockedReason: true,
					type: true,
					projectId: true,
				},
			}),
		// Leaves room for takeableBy's own values
		80,
	)
	return stories
		.filter(
			s =>
				s.projectId === projectId &&
				(PICKABLE_STATES as readonly string[]).includes(s.state) &&
				(type === undefined ? s.type !== 'release' : s.type === type),
		)
		.sort(comparePick)
}

/** The first few of them with the stories they wait for. */
async function describeSkipped(prisma: PrismaClient, waiting: readonly WaitingStory[]) {
	const shown = waiting.slice(0, MAX_SKIPPED)
	const blockers = await storyBlockers(
		prisma,
		shown.map(s => s.id),
	)
	return shown.map(({ id, number, title }) => ({ id, number, title, waitsFor: openBlockers({ blockers: blockers.get(id) }) }))
}

async function nothingToPickUp(ctx: McpContext, projectId: string, type: WorkType | undefined) {
	const groupsPromise = ctx.prisma.story.groupBy({
		by: ['state'],
		where: { projectId, type },
		_count: { _all: true },
	})
	// Work next_story would take if it weren't blocked, or someone else's
	const pickable = { projectId, state: { in: [...PICKABLE_STATES] }, type: type ?? { not: 'release' } }
	const notedPromise = ctx.prisma.story.count({
		where: { ...pickable, blockedReason: { not: null }, ...takeableBy(projectId, ctx.user.id) },
	})
	const waitingPromise = waitingStories(ctx.prisma, projectId, ctx.user.id, type)
	const othersPromise = ctx.prisma.story.count({
		where: { ...pickable, owners: { some: currentOwner(projectId), none: { userId: ctx.user.id } } },
	})
	const [groups, noted, waiting, ownedByOthers] = await Promise.all([groupsPromise, notedPromise, waitingPromise, othersPromise])
	// One with a note as well is counted among the noted
	const blocked = noted + waiting.filter(s => s.blockedReason === null).length
	const skipped = await describeSkipped(ctx.prisma, waiting)
	const count = (state: StoryState) => groups.find(g => g.state === state)?._count._all ?? 0
	const counts = {
		started: count('started'),
		finished: count('finished'),
		delivered: count('delivered'),
		blocked,
		ownedByOthers,
		icebox: count('unscheduled'),
	}
	const scope = type === undefined ? '' : ` ${type}`
	const reasons: string[] = []
	if (blocked > 0) reasons.push(`blocked (${blocked})`)
	if (ownedByOthers > 0) reasons.push(`owned by someone else (${ownedByOthers})`)
	const unblock = noted > 0 ? '; update_story blockedReason null unblocks one' : ''
	const why =
		reasons.length > 0
			? `every rejected or unstarted${scope} story is ${reasons.join(' or ')}${unblock}.`
			: `no rejected or unstarted${scope} stories in the current iteration or backlog.`
	const icebox =
		counts.icebox > 0 ? ` ${counts.icebox} in the icebox; update_story state "unstarted" schedules one if it should be next.` : ''
	const waits = skipped
		.map(s => ` #${s.number} waits for ${s.waitsFor.map(b => `#${b.number} (${b.state})`).join(', ')}.`)
		.join('')
	return { story: null, message: `Nothing to pick up: ${why}${waits}${icebox}`, counts, skipped }
}

export const nextStory = defineTool({
	name: 'next_story',
	description:
		"Pick up the next story to work on, for working the board in a loop: next_story, do the work, update_story state \"finished\", repeat. Takes rejected stories first (they need rework; rejectionReason is the reviewer's note when they left one), then the top unstarted story in board order (current iteration, then backlog). Never picks started, finished, delivered, accepted or closed work, blocked stories, the icebox or releases, and skips stories owned by someone other than this API key's user (unowned ones and your own are fine; an owner who has left the project or is now a viewer counts as none). With start (default true) it moves the story to started under this API key's name, and parallel callers never get the same story. Returns the story with labels and comments newest first, and previousState. skipped names up to 5 stories it passed over because each waits for another story that is not accepted or closed yet (waitsFor: id, number, title, state); they come free by themselves. When nothing is left it returns story: null with a message and counts (including blocked and ownedByOthers), not an error.",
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
			const candidate = await pickNext(ctx.prisma, args.projectId, ctx.user.id, args.type, lost)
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
			const waiting = await waitingStories(ctx.prisma, args.projectId, ctx.user.id, args.type)
			const newestFirst = { ...story, comments: [...(story.comments ?? [])].reverse() }
			return {
				ok: {
					story: {
						...serializeStory(ctx, access.project, newestFirst, true),
						// Still the review note once claiming has moved it to started
						rejectionReason:
							candidate.state === 'rejected' ? latestRejectionReason(newestFirst.comments, story.rejectedAt) : null,
					},
					previousState: candidate.state,
					started: args.start,
					skipped: await describeSkipped(
						ctx.prisma,
						waiting.filter(s => comparePick(s, candidate) < 0),
					),
				},
			}
		}
		return { error: 'Other callers kept claiming the next stories first. Call next_story again.' }
	},
})
