import { closestCorners, KeyboardCode, type CollisionDetection, type KeyboardCoordinateGetter } from '@dnd-kit/core'
import { useRef } from 'react'

export interface DropCard {
	id: string
	top: number
}

/** A column on screen: its drop area's id and its cards, top to bottom. */
export interface DropColumn {
	id: string
	cards: readonly DropCard[]
}

// Space moves a card, so Enter is left to open it
export const boardKeyboardCodes = {
	start: [KeyboardCode.Space],
	cancel: [KeyboardCode.Esc],
	end: [KeyboardCode.Space, KeyboardCode.Enter, KeyboardCode.Tab],
}

/** Where an arrow key takes the picked up card next: another card, or a column for its end. Null stays put. */
export function nextDropTarget(code: string, picked: string, over: string, columns: readonly DropColumn[]): string | null {
	const at = columns.findIndex(c => c.id === over || c.cards.some(card => card.id === over))
	if (at === -1) return null
	const { id, cards } = columns[at]
	const index = over === id ? cards.length : cards.findIndex(card => card.id === over)
	if (code === KeyboardCode.Up) return cards[index - 1]?.id ?? null
	if (code === KeyboardCode.Down) {
		const below = cards[index + 1]
		if (below) return below.id
		// A card from another column drops above the one it is over, so the end is a step of its own
		return index === cards.length || cards.some(card => card.id === picked) ? null : id
	}
	const beside = columns[at + (code === KeyboardCode.Left ? -1 : 1)]
	if (!beside) return null
	if (beside.cards.some(card => card.id === picked)) return picked
	const top = cards[index]?.top ?? cards.at(-1)?.top ?? 0
	const level = [...beside.cards].sort((a, b) => Math.abs(a.top - top) - Math.abs(b.top - top))
	return level[0]?.id ?? beside.id
}

const ARROWS: readonly string[] = [KeyboardCode.Up, KeyboardCode.Down, KeyboardCode.Left, KeyboardCode.Right]

/** Arrow keys step a picked up card from card to card; the pointer drops wherever it is. */
export function useKeyboardDrag(columnOf: (id: string) => 'current' | 'icebox' | null) {
	const target = useRef<string | null>(null)

	const coordinateGetter: KeyboardCoordinateGetter = (event, { active, context }) => {
		if (!ARROWS.includes(event.code)) return
		event.preventDefault()
		const { collisionRect, droppableContainers, droppableRects } = context
		if (!collisionRect) return
		// A hidden column measures nothing
		const spots = droppableContainers
			.getEnabled()
			.map(container => ({ id: String(container.id), rect: droppableRects.get(container.id) }))
			.flatMap(({ id, rect }) => (rect && rect.width > 0 ? [{ id, top: rect.top }] : []))
			.sort((a, b) => a.top - b.top)
		const columns = (['current', 'icebox'] as const).flatMap(column => {
			const id = `${column}-column`
			const cards = spots.filter(spot => spot.id !== id && columnOf(spot.id) === column)
			return cards.length > 0 || spots.some(spot => spot.id === id) ? [{ id, cards }] : []
		})

		const picked = String(active)
		const next = nextDropTarget(event.code, picked, target.current ?? picked, columns)
		const last = columns.find(c => c.id === next)?.cards.at(-1)
		const rect = next === null ? undefined : droppableRects.get(last?.id ?? next)
		if (next === null || !rect) return
		target.current = next
		if (last) return { x: rect.left, y: rect.bottom }
		// Moving down its own column it takes the space the others leave below them
		const own = columns.find(c => c.cards.some(card => card.id === picked))?.cards ?? []
		const isBelow = own.findIndex(card => card.id === next) > own.findIndex(card => card.id === picked)
		return { x: rect.left, y: isBelow ? rect.bottom - collisionRect.height : rect.top }
	}

	const collisionDetection: CollisionDetection = args =>
		args.pointerCoordinates ? closestCorners(args) : [{ id: target.current ?? args.active.id }]

	const reset = () => {
		target.current = null
	}
	return { coordinateGetter, collisionDetection, reset }
}
