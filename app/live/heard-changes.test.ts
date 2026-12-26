import { describe, expect, it } from 'vitest'
import { HeardChanges, type Moment } from './heard-changes'
import { MAX_NAMED_STORIES } from './messages'

const owes = (stories: string[], upTo: number) => ({ stories, upTo })
/** Minutes from the start, on a clock that was set by `dateSetBy` and one that stood still for `slept` of them. */
const later = (minutes: number, { dateSetBy = 0, slept = 0 } = {}): Moment => ({
	date: Date.UTC(2026, 11, 1) + (minutes + dateSetBy) * 60_000,
	running: (minutes - slept) * 60_000,
})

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

describe('never loads for ever', () => {
	it('when the server stops numbering changes: one full load settles each', () => {
		const heard = new HeardChanges()
		heard.hear({ n: 7, stories: ['a'] })
		const unnumbered = {}
		heard.startLoad()(unnumbered)
		expect(heard.owedBy(unnumbered)).toBeNull()
		heard.hear({ n: 8, stories: ['a'] })
		expect(heard.owedBy(unnumbered)).toBe('everything')
	})

	it('when the numbers go back, as after restoring a database, and follows them from there', () => {
		const heard = new HeardChanges()
		heard.hear({ n: 50, stories: ['a'] })
		const restored = { lastChange: 10 }
		heard.startLoad()(restored)
		expect(heard.owedBy(restored)).toBe('everything')
		const again = { lastChange: 10 }
		heard.startLoad()(again)
		expect(heard.owedBy(again)).toBeNull()
		heard.hear({ n: 11, stories: ['b'] })
		expect(heard.owedBy(again)).toEqual(owes(['b'], 11))
	})
})

describe('a number below the board’s own', () => {
	const settle = (heard: HeardChanges, lastChange: number) => {
		const loaded = { lastChange }
		heard.startLoad()(loaded)
		return loaded
	}

	it('can’t hide a change made since a restore: each is owed in full until the numbers agree', () => {
		const heard = new HeardChanges()
		const board = { lastChange: 50 }
		heard.hear({ n: 11, at: 1, stories: ['a'] }, board)
		expect(heard.owedBy(board)).toBe('everything')
		const loaded = settle(heard, 11)
		expect(heard.owedBy(loaded)).toBeNull()
		heard.hear({ n: 12, at: 2, stories: ['b'] }, loaded)
		expect(heard.owedBy(loaded)).toEqual(owes(['b'], 12))
	})

	it('that only came late costs one full load, not more', () => {
		const heard = new HeardChanges()
		const board = { lastChange: 43 }
		heard.hear({ n: 42, at: 1, stories: ['a'] }, board)
		expect(heard.owedBy(board)).toBe('everything')
		expect(heard.owedBy(settle(heard, 43))).toBeNull()
	})

	it('or the same as its own, is only an echo just after it loaded', () => {
		const echoed = new HeardChanges(later(0))
		echoed.hear({ n: 50, at: 1, stories: ['a'] }, { lastChange: 50 }, later(0.1))
		expect(echoed.owedBy({ lastChange: 50 })).toBeNull()
		const restored = new HeardChanges(later(0))
		restored.hear({ n: 50, at: 1, stories: ['a'] }, { lastChange: 50 }, later(1))
		expect(restored.owedBy({ lastChange: 50 })).toBe('everything')
	})

	it('isn’t needed to see a restore when a number comes round again, but the same message twice is nothing', () => {
		const heard = new HeardChanges()
		const board = { lastChange: 42 }
		heard.hear({ n: 42, at: 1, stories: ['a'] }, board)
		heard.hear({ n: 42, at: 1, stories: ['a'] }, board)
		expect(heard.owedBy(board)).toBeNull()
		heard.hear({ n: 42, at: 9, stories: ['b'] }, board)
		expect(heard.owedBy(board)).toBe('everything')
	})
})

it('tells the board that came with the page from one loaded since, which is new even on a page that Back rebuilt', () => {
	const heard = new HeardChanges()
	const loaded = { lastChange: 45 }
	heard.startLoad()(loaded)
	expect([heard.cameWithPage({ lastChange: 41 }), heard.cameWithPage(loaded)]).toEqual([true, false])
})

describe('time alone', () => {
	it('makes a full load due 15 minutes after the last one started, however often the board was patched since', () => {
		const heard = new HeardChanges(later(0))
		const page = { lastChange: 41, iteration: 3 }
		expect(heard.isDue(page, 3, later(14))).toBe(false)
		heard.hear({ n: 42, stories: ['a'] })
		const merged = heard.caughtUp(page, { ...page }, 42)
		expect(heard.isDue(merged, 3, later(14.9))).toBe(false)
		expect(heard.isDue(merged, 3, later(15))).toBe(true)
		expect(heard.owedBy(merged)).toBe('everything')
		// Not again while that load is on its way, or it would never be enough
		const hasLoaded = heard.startLoad(later(15))
		expect(heard.isDue(merged, 3, later(16))).toBe(false)
		const loaded = { lastChange: 42, iteration: 3 }
		hasLoaded(loaded)
		expect(heard.owedBy(loaded)).toBeNull()
		expect(heard.isDue(loaded, 3, later(29))).toBe(false)
		expect(heard.isDue(loaded, 3, later(30))).toBe(true)
	})

	it('makes one due when this computer’s clock was set back, once', () => {
		const heard = new HeardChanges(later(0))
		const board = { lastChange: 41, iteration: 3 }
		expect(heard.isDue(board, 3, later(1, { dateSetBy: -60 }))).toBe(true)
		const loaded = { lastChange: 41, iteration: 3 }
		heard.startLoad(later(1, { dateSetBy: -60 }))(loaded)
		expect(heard.isDue(loaded, 3, later(2, { dateSetBy: -60 }))).toBe(false)
	})

	it('is 15 minutes though the clock was set back by less than has passed, or the computer slept', () => {
		const board = { lastChange: 41, iteration: 3 }
		const setBack = new HeardChanges(later(0))
		expect(setBack.isDue(board, 3, later(14.9, { dateSetBy: -14 }))).toBe(false)
		expect(setBack.isDue(board, 3, later(15, { dateSetBy: -14 }))).toBe(true)
		const slept = new HeardChanges(later(0))
		expect(slept.isDue(board, 3, later(14.9, { slept: 14 }))).toBe(false)
		expect(slept.isDue(board, 3, later(15, { slept: 14 }))).toBe(true)
	})

	it('makes one due when the iteration ends, once', () => {
		const heard = new HeardChanges(later(0))
		const board = { lastChange: 41, iteration: 3 }
		expect(heard.isDue(board, 3, later(1))).toBe(false)
		expect(heard.isDue(board, 4, later(2))).toBe(true)
		// This computer's clock is ahead: the server still says 3
		const loaded = { lastChange: 41, iteration: 3 }
		heard.startLoad(later(2))(loaded)
		expect(heard.isDue(loaded, 4, later(3))).toBe(false)
	})

	it('makes one due when it ended between the page and its first check', () => {
		expect(new HeardChanges(later(0)).isDue({ lastChange: 41, iteration: 3 }, 4, later(0))).toBe(true)
	})

	it('leaves a check only while nothing else happens', () => {
		const heard = new HeardChanges(later(0))
		const board = { lastChange: 41 }
		expect(heard.quietCheck()).toBeNull()
		heard.isDue(board, 3, later(15))
		const check = heard.quietCheck()
		expect(check).not.toBeNull()
		heard.startLoad(later(15))({ lastChange: 41 })
		expect(heard.quietCheck()).toBe(check)
		heard.hear({ n: 42, stories: ['a'] })
		expect(heard.quietCheck()).toBeNull()
	})

	it('leaves none for the end of an iteration, when two boards are meant to differ', () => {
		const heard = new HeardChanges(later(0))
		heard.isDue({ lastChange: 41, iteration: 3 }, 4, later(20))
		expect(heard.quietCheck()).toBeNull()
	})
})

describe('a board that caught up', () => {
	it('is known as patched, and one that loaded in full is not', () => {
		const heard = new HeardChanges()
		const board = { lastChange: 41 }
		const loaded = { lastChange: 42 }
		heard.startLoad()(loaded)
		expect([board, heard.caughtUp(board, { ...board }, 42), loaded].map(b => heard.isPatched(b))).toEqual([false, true, false])
	})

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
