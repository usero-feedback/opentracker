import { describe, expect, it } from 'vitest'
import { dropPosition, endPosition, sameColumnPlacement, transitionPosition } from './story-position'
import type { StoryState } from './tracker-db.server'

const col = (...stories: Array<[string, number, StoryState?]>) =>
	stories.map(([id, position, state]) => ({ id, position, state: state ?? ('unstarted' as const) }))

// Sort by position and read back the ids, the way the board renders a column
const order = (stories: Array<{ id: string; position: number }>) =>
	[...stories].sort((a, b) => a.position - b.position).map(s => s.id)

describe('transitionPosition', () => {
	it('puts a started story after finished and delivered ones, above other started and unstarted ones', () => {
		const column = col(['d', 0, 'delivered'], ['f', 1, 'finished'], ['s', 2, 'started'], ['u', 3])
		const position = transitionPosition(column, 'started')
		expect(order([...column, { id: 'new', position }])).toEqual(['d', 'f', 'new', 's', 'u'])
	})

	it('keeps a newly started story below delivered ones even when positions are close together', () => {
		const column = col(['d', 5, 'delivered'], ['s', 5.5, 'started'])
		const position = transitionPosition(column, 'started')
		expect(order([...column, { id: 'new', position }])).toEqual(['d', 'new', 's'])
	})

	it('goes to the top when nothing ranks above it, and to 0 in an empty column', () => {
		expect(transitionPosition(col(['s', 3, 'started'], ['u', 4]), 'delivered')).toBe(2)
		expect(transitionPosition([], 'started')).toBe(0)
	})

	it('goes to the bottom after the last higher-ranked story', () => {
		expect(transitionPosition(col(['d', 0, 'delivered'], ['f', 1, 'finished']), 'unstarted')).toBe(2)
	})
})

describe('dropPosition', () => {
	const column = col(['a', 0], ['b', 1], ['c', 2])

	it('drops before the top card from another column', () => {
		const position = dropPosition(column, 'x', 'a', 'before')
		expect(position).not.toBeNull()
		expect(order([...column, { id: 'x', position: position ?? NaN }])).toEqual(['x', 'a', 'b', 'c'])
	})

	it('drops after a card, between it and the next', () => {
		expect(dropPosition(column, 'x', 'b', 'after')).toBe(1.5)
		expect(dropPosition(column, 'x', 'c', 'after')).toBe(3)
	})

	it('moves a card up to the very top of its own column', () => {
		const placement = sameColumnPlacement(column, 'c', 'a')
		expect(placement).toBe('before')
		const position = dropPosition(column, 'c', 'a', placement)
		expect(order(column.map(s => (s.id === 'c' ? { ...s, position: position ?? NaN } : s)))).toEqual(['c', 'a', 'b'])
	})

	it('moves a card down past the target in its own column', () => {
		const placement = sameColumnPlacement(column, 'a', 'c')
		expect(placement).toBe('after')
		const position = dropPosition(column, 'a', 'c', placement)
		expect(order(column.map(s => (s.id === 'a' ? { ...s, position: position ?? NaN } : s)))).toEqual(['b', 'c', 'a'])
	})

	it('returns null when the target is not in the column', () => {
		expect(dropPosition(column, 'x', 'missing', 'before')).toBeNull()
	})

	it('ends a column one past its last card', () => {
		expect(endPosition(column)).toBe(3)
		expect(endPosition([])).toBe(0)
	})
})
