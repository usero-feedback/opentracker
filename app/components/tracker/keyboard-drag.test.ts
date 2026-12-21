import { describe, expect, it } from 'vitest'
import { nextDropTarget, type DropColumn } from './keyboard-drag'

const cards = (...ids: string[]) => ids.map((id, i) => ({ id, top: 100 + i * 50 }))
const board: DropColumn[] = [
	{ id: 'current-column', cards: cards('a', 'b', 'c') },
	{ id: 'icebox-column', cards: cards('x', 'y') },
]
// Presses the keys one after another, staying put where there is nowhere to go
const walk = (picked: string, keys: string[], columns = board) => {
	let over = picked
	return keys.map(key => (over = nextDropTarget(`Arrow${key}`, picked, over, columns) ?? over))
}

describe('nextDropTarget', () => {
	it('steps up and down its own column and stops at both ends', () => {
		expect(walk('b', ['Up', 'Up', 'Down', 'Down', 'Down'])).toEqual(['a', 'a', 'b', 'c', 'c'])
	})

	it('crosses to the card level with it, down to the end of that column, and back home', () => {
		expect(walk('b', ['Right', 'Down', 'Down', 'Up', 'Left'])).toEqual(['y', 'icebox-column', 'icebox-column', 'y', 'b'])
		expect(walk('c', ['Right'])).toEqual(['y'])
	})

	it('goes nowhere past the outer columns, and into an empty one', () => {
		expect(walk('a', ['Left'])).toEqual(['a'])
		const empty = [board[0], { id: 'icebox-column', cards: [] }]
		expect(walk('a', ['Right', 'Up', 'Down', 'Left'], empty)).toEqual(['icebox-column', 'icebox-column', 'icebox-column', 'a'])
	})

	it('stays in the only column on screen', () => {
		expect(walk('x', ['Left', 'Right', 'Down'], [board[1]])).toEqual(['x', 'x', 'y'])
	})
})
