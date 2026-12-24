import { z } from 'zod'
import type { StoryState } from './tracker-db.server'

/** How many changes back a story, and a tab, can go. */
export const UNDO_MAX = 10

const State = z.enum([
	'unscheduled',
	'unstarted',
	'started',
	'finished',
	'delivered',
	'accepted',
	'rejected',
	'closed',
] as const satisfies readonly StoryState[])

const time = z.iso.datetime().transform(value => new Date(value))

const PlaceSchema = z.object({
	state: State,
	position: z.number(),
	iteration: z.number().int().nullable(),
	acceptedAt: time.nullable(),
	startedAt: time.nullable(),
	startedByKeyId: z.string().nullable(),
	finishedAt: time.nullable(),
	rejectedAt: time.nullable(),
})

/** Everything a change of state or place writes. */
export type StoryPlaceValues = z.infer<typeof PlaceSchema>

/** The stories a moved one stood between, by id, nearest first. */
const NearSchema = z.object({ above: z.array(z.string()), below: z.array(z.string()) })
export type StoryNear = z.infer<typeof NearSchema>

/** How many of them a move keeps on each side: enough to outvote one that has moved away since. */
export const NEAR_MAX = 3

const MoveSchema = z.object({
	id: z.string(),
	/** The person who made it */
	by: z.string(),
	/** The state it left the story in */
	to: State,
	/** Also the time on the owner a start added */
	at: time,
	before: PlaceSchema,
	/** Only for a move: a change of state by a button never reads the list */
	near: NearSchema.optional(),
})

/** One person's change of a story's state or place, with what it replaced. */
export type StoryMoveRecord = z.infer<typeof MoveSchema>

/** A story's stored moves, newest first; none past a change that can't be undone. */
export function readMoves(stored: string | null): StoryMoveRecord[] {
	if (stored === null) return []
	try {
		return z.array(MoveSchema).safeParse(JSON.parse(stored)).data ?? []
	} catch {
		return []
	}
}

export function storeMoves(moves: readonly StoryMoveRecord[]): string | null {
	return moves.length === 0 ? null : JSON.stringify(moves.slice(0, UNDO_MAX))
}

/** What a change by an agent, GitHub or a move between projects leaves instead: nothing before it can be undone, and no two are equal. */
export const sealedMoves = (): string => JSON.stringify({ sealed: crypto.randomUUID() })

/** The stored moves with this one on top. Several writes with one id are one change, from before the first. */
export function withMove(stored: string | null, move: StoryMoveRecord): StoryMoveRecord[] {
	const [top, ...rest] = readMoves(stored)
	if (!top) return [move]
	return top.id === move.id ? [{ ...move, before: top.before, near: top.near }, ...rest] : [move, top, ...rest]
}

/** What the board's answer to a change of state or place says of it, so the tab can ask to undo it. */
export const UndoStepSchema = z.object({
	id: z.string(),
	projectId: z.string(),
	storyId: z.string(),
	number: z.number(),
	title: z.string(),
	from: State,
	/** The same as `from` for a move within a list */
	to: State,
})
export type UndoStep = z.infer<typeof UndoStepSchema>

type Done = Pick<UndoStep, 'from' | 'to' | 'number'>

const WORDS: Record<StoryState, { did: string; doing: string; to?: string }> = {
	unscheduled: { did: 'Moved', doing: 'moving', to: ' to the icebox' },
	unstarted: { did: 'Moved', doing: 'moving', to: ' to the backlog' },
	started: { did: 'Started', doing: 'starting' },
	finished: { did: 'Finished', doing: 'finishing' },
	delivered: { did: 'Delivered', doing: 'delivering' },
	accepted: { did: 'Accepted', doing: 'accepting' },
	rejected: { did: 'Rejected', doing: 'rejecting' },
	closed: { did: 'Closed', doing: 'closing' },
}

function wordsFor({ from, to }: Done): { did: string; doing: string; to?: string } {
	if (from === to) return { did: 'Moved', doing: 'moving' }
	return from === 'closed' ? { did: 'Reopened', doing: 'reopening' } : WORDS[to]
}

/** What was done: "Accepted TR-12". */
export function didText(step: Done): string {
	const { did, to = '' } = wordsFor(step)
	return `${did} TR-${step.number}${to}`
}

/** What was undone: "accepting TR-12", as "Undone: Accepted TR-12" reads as if it is accepted. */
export function doingText(step: Done): string {
	const { doing, to = '' } = wordsFor(step)
	return `${doing} TR-${step.number}${to}`
}

export type UndoRefusal = 'gone' | 'changed'

export function undoRefusalText(refusal: UndoRefusal): string {
	return refusal === 'gone'
		? 'This story was deleted or moved to another project, so nothing was undone.'
		: 'This story has changed since, so nothing was undone.'
}
