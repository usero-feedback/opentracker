import type { PrismaClient } from '@prisma/client'
import type { StoryMove } from './record-move.server'
import {
	columnOfState,
	compareCurrentOrder,
	comparePosition,
	dropNeighbours,
	dropSlot,
	endPosition,
	fitsDrop,
	fittingSlots,
	groupIn,
	isWorkInProgress,
	MIN_GAP,
	SETTLED_STATES,
	type BoardColumn,
	type Drop,
	type DropPlacement,
} from './story-position'
import { REOPEN_FIRST } from './story-state'
import type { createTrackerDb, StoryState } from './tracker-db.server'
import { NEAR_MAX, type StoryMoveRecord, type StoryNear, type UndoRefusal } from './undo'

type TrackerDb = Pick<ReturnType<typeof createTrackerDb>, 'getStoryState' | 'reorderStory' | 'makeRoomBetween' | 'recordMove'>

/** Next to another story, in whichever list that one is in, at one end of a list, or where the board's own drop saw it go. */
export type StoryPlace =
	| { placement: DropPlacement; storyId: string }
	| { placement: 'top' | 'bottom'; column: BoardColumn }
	| ({ placement: 'spot' } & Drop)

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
	| { ok: false; error: string; reason: 'missing' | 'accepted' | 'closed' | 'elsewhere' | 'busy' }

// Each pass reads the board again, after making room or after someone else got in the way
const ATTEMPTS = 12

async function openStories(prisma: PrismaClient, projectId: string): Promise<OpenStory[]> {
	const rows = await prisma.story.findMany({
		where: { projectId, state: { notIn: [...SETTLED_STATES] } },
		select: { id: true, number: true, position: true, state: true },
	})
	return rows.map(row => ({ ...row, state: row.state as StoryState })).sort(compareCurrentOrder)
}

const columnOf = (story: OpenStory) => columnOfState(story.state)

/** A random spot between two neighbours, so two agents dropping in the same place at once don't share a position. */
function spotBetween(above: OpenStory | undefined, below: OpenStory | undefined, column: OpenStory[]): number {
	const spread = 0.25 + Math.random() / 2
	if (above) return above.position + (below ? below.position - above.position : 2) * spread
	return below ? below.position - 2 * spread : endPosition(column) + spread
}

/** Drops a story where a drag on the board would put it, from the positions as they are now, and records who moved it. */
export async function placeStory(
	prisma: PrismaClient,
	db: TrackerDb,
	projectId: string,
	id: string,
	place: StoryPlace,
): Promise<PlacedStory> {
	const saved: SavedMove = { move: null }
	const placed = await findPlace(prisma, db, projectId, id, place, saved)
	if (saved.move) await db.recordMove(saved.move)
	return placed
}

/** What a placement saved within one list; null when it saved nothing or changed the story's state, which has its own row. */
interface SavedMove {
	move: StoryMove | null
}

async function findPlace(
	prisma: PrismaClient,
	db: TrackerDb,
	projectId: string,
	id: string,
	place: StoryPlace,
	saved: SavedMove,
): Promise<PlacedStory> {
	const notOpen = async (storyId: string): Promise<PlacedStory> => {
		const found = await db.getStoryState(storyId)
		if (!found) return { ok: false, reason: 'missing', error: `Story ${storyId} not found in project ${projectId}.` }
		const reason = found.state === 'closed' ? 'closed' : 'accepted'
		if (storyId === id) {
			return { ok: false, reason, error: reason === 'closed' ? REOPEN_FIRST : 'Accepted stories cannot be moved.' }
		}
		const error = `Story ${storyId} is ${reason}, so it is not in the backlog or icebox. Pick another one.`
		return { ok: false, reason, error }
	}
	for (let attempt = 0; attempt < ATTEMPTS; attempt++) {
		const open = await openStories(prisma, projectId)
		const story = open.find(s => s.id === id)
		if (!story) return notOpen(id)
		const target = 'storyId' in place ? open.find(s => s.id === place.storyId) : undefined
		if ('storyId' in place && !target) return notOpen(place.storyId)
		const column = (target ? columnOf(target) : 'column' in place ? place.column : null) ?? 'current'
		// A move within a column was never meant to take the story back out of another
		if (place.placement === 'spot' && place.from === column && columnOf(story) !== column) {
			return { ok: false, reason: 'elsewhere', error: `Story ${id} was moved to another column.` }
		}

		const stories = open.filter(s => columnOf(s) === column)
		// Work in progress and unstarted stories each keep to their own part of Current
		const { state, peers } = groupIn(stories, story, column)
		const others = peers.filter(s => s.id !== id)
		const isPeer = (s: OpenStory | undefined) => s !== undefined && isWorkInProgress(s.state) === isWorkInProgress(state)
		const neighboursAt = (slot: number) => ({ above: others[slot - 1], below: others[slot] })
		const own = peers.findIndex(s => s.id === id)
		const overId = target?.id ?? (place.placement === 'top' ? others[0]?.id : undefined) ?? null
		const placement = place.placement === 'before' || place.placement === 'top' ? 'before' : 'after'
		const neighbours =
			place.placement === 'spot'
				? neighboursAt(dropSlot(peers, id, place) ?? own)
				: dropNeighbours(stories, id, state, overId, placement)
		if (!neighbours) return notOpen(id)
		const { above, below } = neighbours

		const alreadyThere = own !== -1 && peers[own - 1]?.id === above?.id && peers[own + 1]?.id === below?.id
		const position = spotBetween(above, below, stories)
		if (!alreadyThere) {
			if (above && below && below.position - above.position < MIN_GAP) {
				// The story itself moves along with its old neighbours, so an undo still finds it between them
				await db.makeRoomBetween(id, above, below, peers.slice(peers.indexOf(below)))
				continue
			}
			const moved = await db.reorderStory(id, position, column, nearOf(open, story))
			if ('error' in moved) {
				// Accepted or closed since the read: the next pass finds it gone and says which
				if (moved.status === 400) continue
				return { ok: false, reason: moved.status === 404 ? 'missing' : 'busy', error: moved.error }
			}
			if (own !== -1 && columnOfState(moved.from) === column) {
				saved.move ??= {
					storyId: id,
					start: { above: peers[own - 1], below: peers[own + 1], at: story.position },
					others,
					slot: own,
				}
			}
		}
		// Saved again when the others shifted meanwhile: it still started where the first save found it
		if (saved.move) saved.move = { ...saved.move, others, slot: below ? others.indexOf(below) : others.length }

		const after = (await openStories(prisma, projectId)).filter(s => columnOf(s) === column)
		const now = after.findIndex(s => s.id === id)
		if (place.placement === 'spot') {
			const landed = after[now]
			// The others were shifted as this was saved, so look for the spot again; if this one was moved, that stands.
			// Not compared exactly, as D1 rounds the last digits
			const isWhereSaved = landed !== undefined && Math.abs(landed.position - position) < MIN_GAP
			if (isWhereSaved && !fitsDrop(groupIn(after, landed, column).peers, id, place)) continue
			return { ok: true, above: after[now - 1]?.id ?? null, below: after[now + 1]?.id ?? null, exact: true }
		}
		const [up, down] = now === -1 ? [undefined, undefined] : [after[now - 1], after[now + 1]]
		const exact = {
			before: down !== undefined && down.id === target?.id,
			after: up !== undefined && up.id === target?.id,
			top: !isPeer(up),
			bottom: down === undefined,
		}[place.placement]
		return { ok: true, above: up?.id ?? null, below: down?.id ?? null, exact: now !== -1 && exact }
	}
	return { ok: false, reason: 'busy', error: 'Others kept moving stories at the same time. Try again.' }
}

/** A story's move from one position to another in its own list, for its history; null when it passed nothing. */
function moveIn(open: OpenStory[], story: OpenStory, column: BoardColumn, from: number, to: number): StoryMove | null {
	const others = groupIn(open, story, column).peers.filter(s => s.id !== story.id)
	const slotAt = (position: number) => others.filter(s => comparePosition(s, { ...story, position }) < 0).length
	const [start, slot] = [slotAt(from), slotAt(to)]
	if (start === slot) return null
	return { storyId: story.id, start: { above: others[start - 1], below: others[start], at: from }, others, slot }
}

/** The stories around it in its own list, for an undo to find its place by. */
function nearOf(open: OpenStory[], story: OpenStory): StoryNear {
	const ids = groupIn(open, story, columnOf(story) ?? 'current').peers.map(s => s.id)
	const own = ids.indexOf(story.id)
	return { above: ids.slice(0, own).reverse().slice(0, NEAR_MAX), below: ids.slice(own + 1, own + 1 + NEAR_MAX) }
}

/**
 * Whether the position a story had is still between the stories it stood between. Many drops into one spot use up the room there,
 * and making more moves those on, past the positions others left behind.
 */
function isPlaceThere(open: OpenStory[], id: string, { before, near }: StoryMoveRecord): boolean {
	const story = open.find(s => s.id === id)
	const column = columnOfState(before.state)
	if (!story || !column || !near) return true
	const was = { ...story, state: before.state, position: before.position }
	const others = groupIn(open, was, column).peers.filter(s => s.id !== id)
	const slot = others.filter(s => comparePosition(s, was) < 0).length
	return fittingSlots(others, { ...near, at: before.position }).includes(slot)
}

/** Undoes a person's change of a story's state or place; null once it is undone, else why nothing was. */
export async function undoStoryMove(
	prisma: PrismaClient,
	db: Pick<ReturnType<typeof createTrackerDb>, 'undoMove' | 'recordMove'>,
	projectId: string,
	id: string,
	moveId: string,
): Promise<UndoRefusal | null> {
	let open: OpenStory[] = []
	const undone = await db.undoMove(id, moveId, async move => {
		// A change by a button kept no neighbours, and says nothing of a move in history
		if (!move.near) return true
		open = await openStories(prisma, projectId)
		return isPlaceThere(open, id, move)
	})
	if (typeof undone === 'string') return undone
	const { from, to } = undone
	const column = columnOfState(to.state)
	// A change of state has its own row in history, as it does everywhere
	if (from.state !== to.state || column === null) return null
	const story = open.find(s => s.id === id)
	const move = story && moveIn(open, story, column, from.position, to.position)
	if (move) await db.recordMove(move)
	return null
}

/** A drop from a tab opened before drops said what stood around them: the position it worked out, saved as it is. */
export async function placeAt(
	prisma: PrismaClient,
	db: TrackerDb,
	projectId: string,
	id: string,
	position: number,
	column: BoardColumn,
): Promise<Awaited<ReturnType<TrackerDb['reorderStory']>>> {
	// Only history needs the board as it was, so the move is saved without it
	const open = await openStories(prisma, projectId).catch((error: unknown): OpenStory[] => {
		console.error(`placeAt could not read the board (storyId=${id}):`, error)
		return []
	})
	const story = open.find(s => s.id === id)
	const moved = await db.reorderStory(id, position, column, story && nearOf(open, story))
	if ('error' in moved || !story || columnOf(story) !== column || columnOfState(moved.from) !== column) return moved
	const move = moveIn(open, story, column, story.position, position)
	if (move) await db.recordMove(move)
	return moved
}
