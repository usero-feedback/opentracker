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
})

/** Everything a change of state or place writes. */
export type StoryPlaceValues = z.infer<typeof PlaceSchema>

const MoveSchema = z.object({
	id: z.string(),
	/** The person who made it */
	by: z.string(),
	/** The state it left the story in */
	to: State,
	/** Also the time on the owner a start added */
	at: time,
	before: PlaceSchema,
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
	return top.id === move.id ? [{ ...move, before: top.before }, ...rest] : [move, top, ...rest]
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

/** What was done, as in "Accepted TR-12". */
export function undoStepText({ from, to, number }: Pick<UndoStep, 'from' | 'to' | 'number'>): string {
	const story = `TR-${number}`
	if (from === to) return `Moved ${story}`
	if (from === 'closed') return `Reopened ${story}`
	switch (to) {
		case 'unscheduled':
			return `Moved ${story} to the icebox`
		case 'unstarted':
			return `Moved ${story} to the backlog`
		case 'started':
			return `Started ${story}`
		case 'finished':
			return `Finished ${story}`
		case 'delivered':
			return `Delivered ${story}`
		case 'accepted':
			return `Accepted ${story}`
		case 'rejected':
			return `Rejected ${story}`
		case 'closed':
			return `Closed ${story}`
	}
}

export type UndoRefusal = 'gone' | 'changed'

export function undoRefusalText(refusal: UndoRefusal): string {
	return refusal === 'gone'
		? 'This story was deleted or moved to another project, so nothing was undone.'
		: 'This story has changed since, so nothing was undone.'
}
