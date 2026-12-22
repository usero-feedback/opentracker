import { z } from 'zod'

/** Moves by one actor of one story, with no other change to it between them, are one row while the first is this recent. */
export const MOVE_FOLD_MS = 10 * 60 * 1000

const TITLE_MAX = 100

/** The newest `max` of a story's changes that keep every change but moves for as long as there are moves to leave out; oldest first. */
export function withoutOldMoves<T extends { field: string }>(events: readonly T[], max: number): T[] {
	let extra = events.length - max
	return events.filter(e => extra <= 0 || e.field !== 'position' || extra-- <= 0)
}

// The title as it was, since the story next to it may be renamed, moved or deleted later
const NeighbourSchema = z.object({ number: z.number().int(), title: z.string() }).nullable()
const StartSchema = z.object({ above: NeighbourSchema, below: NeighbourSchema, at: z.number() })
const EndSchema = z.object({ move: z.enum(['up', 'down']), above: NeighbourSchema, below: NeighbourSchema })

export type MoveNeighbour = z.infer<typeof NeighbourSchema>
export type MoveStart = z.infer<typeof StartSchema>
export type MoveEnd = z.infer<typeof EndSchema>

export const neighbourOf = (story: { number: number; title: string }): MoveNeighbour => ({
	number: story.number,
	title: Array.from(story.title).slice(0, TITLE_MAX).join(''),
})

// `move` comes first, so a query can tell the two directions apart
export const storedMove = ({ move, above, below }: MoveEnd): string => JSON.stringify({ move, above, below })
export const storedStart = ({ above, below, at }: MoveStart): string => JSON.stringify({ above, below, at })

/** How every stored move in this direction begins. */
export const movePrefix = (move: MoveEnd['move']): string => `{"move":"${move}"`

function read<T>(schema: z.ZodType<T>, stored: string | null): T | null {
	if (stored === null) return null
	try {
		return schema.safeParse(JSON.parse(stored)).data ?? null
	} catch {
		// An imported file can hold any text here
		return null
	}
}

export const readMoveStart = (stored: string | null): MoveStart | null => read(StartSchema, stored)

type NameNeighbour = (story: NonNullable<MoveNeighbour>) => string

const SHORT_TITLE = 40

function shortTitle(title: string): string {
	const letters = Array.from(title.trim())
	if (letters.length <= SHORT_TITLE) return letters.join('')
	// Whole words only
	return `${letters
		.slice(0, SHORT_TITLE)
		.join('')
		.replace(/\s+\S*$/, '')}…`
}

// The board writes story numbers as TR-5; MCP and REST answers have always said #5
export const forAgents: NameNeighbour = n => `#${n.number} ${n.title}`.trimEnd()
export const forTeam: NameNeighbour = n => `TR-${n.number} ${shortTitle(n.title)}`.trimEnd()
export const forVisitors: NameNeighbour = n => `TR-${n.number}`

/** A stored move in words: from "below TR-12 Fix login" to "up, above TR-5 Add tax". */
export function moveText(
	stored: { oldValue: string | null; newValue: string | null },
	name: NameNeighbour,
): { oldValue: string | null; newValue: string | null } {
	const above = (n: MoveNeighbour) => n && `above ${name(n)}`
	const below = (n: MoveNeighbour) => n && `below ${name(n)}`
	const start = readMoveStart(stored.oldValue)
	const end = read(EndSchema, stored.newValue)
	// A story moved up passed the one below it now; one moved down, the one above
	const place = end && (end.move === 'up' ? (above(end.below) ?? below(end.above)) : (below(end.above) ?? above(end.below)))
	return {
		oldValue: start && (below(start.above) ?? above(start.below)),
		newValue: end && (place === null ? end.move : `${end.move}, ${place}`),
	}
}
