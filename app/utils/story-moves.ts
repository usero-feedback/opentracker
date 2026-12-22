import { z } from 'zod'

/** Moves by one actor of one story, with no other change to it between them, are one row while the first is this recent. */
export const MOVE_FOLD_MS = 10 * 60 * 1000

const TITLE_MAX = 100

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

/** A stored move as people and agents read it: from "below #12 Fix login" to "up, above #5 Add tax". */
export function moveText(
	stored: { oldValue: string | null; newValue: string | null },
	{ titles }: { titles: boolean },
): { oldValue: string | null; newValue: string | null } {
	const name = (n: NonNullable<MoveNeighbour>) => (titles ? `#${n.number} ${n.title}` : `#${n.number}`)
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
