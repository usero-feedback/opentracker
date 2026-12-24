import { describe, expect, it } from 'vitest'
import { HeardChanges } from './heard-changes'
import { MAX_NAMED_STORIES } from './messages'

const owes = (stories: string[], upTo: number) => ({ stories, upTo })

describe('what a board owes', () => {
	it('is the stories of every change after its own', () => {
		const heard = new HeardChanges()
		const board = { lastChange: 41 }
		expect(heard.owedBy(board)).toBeNull()
		heard.hear({ n: 41, stories: ['old'] })
		expect(heard.owedBy(board)).toBeNull()
		heard.hear({ n: 42, stories: ['a'] })
		heard.hear({ n: 43, stories: ['b', 'a'] })
		heard.hear({ n: 44, stories: [] })
		expect(heard.owedBy(board)).toEqual(owes(['a', 'b'], 44))
		expect(heard.owedBy({ lastChange: 43 })).toEqual(owes([], 44))
	})

	it('is everything while a number is missing, and only the stories once a late one fills the gap', () => {
		const heard = new HeardChanges()
		const board = { lastChange: 41 }
		heard.hear({ n: 43, stories: ['b'] })
		expect(heard.owedBy(board)).toBe('everything')
		heard.hear({ n: 42, stories: ['a'] })
		expect(heard.owedBy(board)).toEqual(owes(['a', 'b'], 43))
	})

	it('is nothing more for a change heard twice', () => {
		const heard = new HeardChanges()
		heard.hear({ n: 42, stories: ['a'] })
		heard.hear({ n: 42, stories: ['a'] })
		expect(heard.owedBy({ lastChange: 41 })).toEqual(owes(['a'], 42))
		expect(heard.owedBy({ lastChange: 42 })).toBeNull()
	})

	it('is everything past the number of stories one request may ask for', () => {
		const heard = new HeardChanges()
		const ids = Array.from({ length: MAX_NAMED_STORIES }, (_, i) => `s${i}`)
		heard.hear({ n: 1, stories: ids })
		expect(heard.owedBy({ lastChange: 0 })).toEqual(owes(ids, 1))
		heard.hear({ n: 2, stories: ['more'] })
		expect(heard.owedBy({ lastChange: 0 })).toBe('everything')
		expect(heard.owedBy({ lastChange: 1 })).toEqual(owes(['more'], 2))
	})

	it.each([
		['a bulk change', { n: 42 }],
		['a bulk change the board says it has', { n: 41 }],
		['a change that has no number', {}],
	])('after %s is everything, until a full load that started since', (_, message) => {
		const heard = new HeardChanges()
		const board = { lastChange: 41 }
		const early = heard.startLoad()
		heard.hear(message)
		expect(heard.owedBy(board)).toBe('everything')

		const fromBefore = { lastChange: 42 }
		early(fromBefore)
		expect(heard.owedBy(fromBefore)).toBe('everything')

		const loaded = { lastChange: 42 }
		heard.startLoad()(loaded)
		expect(heard.owedBy(loaded)).toBeNull()
		// The page drops a load now and then, and the board on screen still owes it
		expect(heard.owedBy(board)).toBe('everything')
	})

	it('is everything for a board from a server that numbers nothing, once it hears of any change', () => {
		const heard = new HeardChanges()
		expect(heard.owedBy({})).toBeNull()
		heard.hear({ n: 7, stories: ['a'] })
		expect(heard.owedBy({})).toBe('everything')
	})
})

describe('a board that caught up', () => {
	it('owes only what came after what it asked for', () => {
		const heard = new HeardChanges()
		const board = { lastChange: 41, name: 'Acme' }
		heard.hear({ n: 42, stories: ['a'] })
		const merged = heard.caughtUp(board, { ...board }, 42)
		expect(merged).toEqual({ lastChange: 42, name: 'Acme' })
		expect(heard.owedBy(merged)).toBeNull()
		heard.hear({ n: 43, stories: ['b'] })
		expect(heard.owedBy(merged)).toEqual(owes(['b'], 43))
	})

	it('still owes the full load the board before it did', () => {
		const heard = new HeardChanges()
		const board = { lastChange: 41 }
		heard.missed()
		expect(heard.owedBy(heard.caughtUp(board, { ...board }, 42))).toBe('everything')
		const loaded = { lastChange: 42 }
		heard.startLoad()(loaded)
		expect(heard.owedBy(heard.caughtUp(loaded, { ...loaded }, 43))).toBeNull()
	})
})
