import type { PrismaClient } from '@prisma/client'
import {
	compareCurrentOrder,
	dropNeighbours,
	endPosition,
	isWorkInProgress,
	MIN_GAP,
	type DropPlacement,
} from './story-position'
import type { createTrackerDb, StoryState } from './tracker-db.server'

type TrackerDb = Pick<ReturnType<typeof createTrackerDb>, 'getStoryState' | 'reorderStory' | 'makeRoomBetween'>

/** Next to another story, in whichever list that one is in, or at one end of a list. */
export type StoryPlace =
	| { placement: DropPlacement; storyId: string }
	| { placement: 'top' | 'bottom'; column: 'current' | 'icebox' }

interface OpenStory {
	id: string
	number: number
	position: number
	state: StoryState
}

export type PlacedStory =
	| {
			ok: true
			/** The stories right above and below it on the board now */
			above: string | null
			below: string | null
			/** Whether that is where it was asked to go */
			exact: boolean
	  }
	| { ok: false; error: string }

// Each pass reads the board again, after making room or after someone else got in the way
const ATTEMPTS = 12

async function openStories(prisma: PrismaClient, projectId: string): Promise<OpenStory[]> {
	const rows = await prisma.story.findMany({
		where: { projectId, state: { not: 'accepted' } },
		select: { id: true, number: true, position: true, state: true },
	})
	return rows.map(row => ({ ...row, state: row.state as StoryState })).sort(compareCurrentOrder)
}

const columnOf = (story: OpenStory) => (story.state === 'unscheduled' ? 'icebox' : 'current')

/** A random spot between two neighbours, so two agents dropping in the same place at once don't share a position. */
function spotBetween(above: OpenStory | undefined, below: OpenStory | undefined, column: OpenStory[]): number {
	const spread = 0.25 + Math.random() / 2
	if (above) return above.position + (below ? below.position - above.position : 2) * spread
	return below ? below.position - 2 * spread : endPosition(column) + spread
}

/** Drops a story where a drag on the board would put it, from the positions as they are now. */
export async function placeStory(
	prisma: PrismaClient,
	db: TrackerDb,
	projectId: string,
	id: string,
	place: StoryPlace,
): Promise<PlacedStory> {
	const notOpen = async (storyId: string): Promise<PlacedStory> => {
		const found = await db.getStoryState(storyId)
		if (!found) return { ok: false, error: `Story ${storyId} not found in project ${projectId}.` }
		if (storyId === id) return { ok: false, error: 'Accepted stories cannot be moved.' }
		return { ok: false, error: `Story ${storyId} is accepted, so it is not in the backlog or icebox. Pick another one.` }
	}
	for (let attempt = 0; attempt < ATTEMPTS; attempt++) {
		const open = await openStories(prisma, projectId)
		const story = open.find(s => s.id === id)
		if (!story) return notOpen(id)
		const target = 'storyId' in place ? open.find(s => s.id === place.storyId) : undefined
		if ('storyId' in place && !target) return notOpen(place.storyId)
		const column = target ? columnOf(target) : 'column' in place ? place.column : 'current'

		const stories = open.filter(s => columnOf(s) === column)
		const state = column === 'icebox' ? 'unscheduled' : story.state === 'unscheduled' ? 'unstarted' : story.state
		// Work in progress and unstarted stories each keep to their own part of Current
		const isPeer = (s: OpenStory | undefined) => s !== undefined && isWorkInProgress(s.state) === isWorkInProgress(state)
		const peers = stories.filter(isPeer)
		const top = peers.find(s => s.id !== id)?.id
		const overId = target?.id ?? (place.placement === 'top' ? top : undefined) ?? null
		const placement = place.placement === 'before' || place.placement === 'top' ? 'before' : 'after'
		const neighbours = dropNeighbours(stories, id, state, overId, placement)
		if (!neighbours) return notOpen(id)
		const { above, below } = neighbours

		const own = peers.findIndex(s => s.id === id)
		const alreadyThere = own !== -1 && peers[own - 1]?.id === above?.id && peers[own + 1]?.id === below?.id
		if (!alreadyThere) {
			if (above && below && below.position - above.position < MIN_GAP) {
				const others = peers.filter(s => s.id !== id)
				await db.makeRoomBetween(id, above, below, others.slice(others.indexOf(below)))
				continue
			}
			const moved = await db.reorderStory(id, spotBetween(above, below, stories), column)
			if ('error' in moved) return { ok: false, error: moved.error }
		}

		const after = (await openStories(prisma, projectId)).filter(s => columnOf(s) === column)
		const now = after.findIndex(s => s.id === id)
		const [up, down] = now === -1 ? [undefined, undefined] : [after[now - 1], after[now + 1]]
		const exact = {
			before: down !== undefined && down.id === target?.id,
			after: up !== undefined && up.id === target?.id,
			top: !isPeer(up),
			bottom: down === undefined,
		}[place.placement]
		return { ok: true, above: up?.id ?? null, below: down?.id ?? null, exact: now !== -1 && exact }
	}
	return { ok: false, error: 'Others kept moving stories at the same time. Try again.' }
}
