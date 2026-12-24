import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Descriptions, DESCRIPTIONS_PER_REQUEST, type StoryDescription } from './descriptions'

beforeEach(() => void vi.useFakeTimers())
afterEach(() => void vi.useRealTimers())

const at = (id: string, version: number, text = `${id} at ${version}`): StoryDescription => ({ id, version, text })

/** A server whose answers land only when told to. */
function slow() {
	const asked: Array<{ ids: readonly string[]; answer: (descriptions: StoryDescription[]) => void; fail: () => void }> = []
	const store = new Descriptions(
		ids =>
			new Promise((resolve, reject) =>
				asked.push({ ids, answer: resolve, fail: () => reject(new TypeError('Failed to fetch')) }),
			),
	)
	return { store, asked }
}
const gathered = () => vi.advanceTimersByTimeAsync(200)
const ids = (count: number, from = 0) => Array.from({ length: count }, (_, i) => `s${from + i}`)

describe('what is kept', () => {
	it('is current only for the version of the story it was read with, or an older one', () => {
		const { store } = slow()
		store.keep(at('a', 5))
		expect(store.isCurrent({ id: 'a', version: 5 })).toBe(true)
		expect(store.isCurrent({ id: 'a', version: 4 })).toBe(true)
		expect(store.isCurrent({ id: 'a', version: 6 })).toBe(false)
		expect(store.isCurrent({ id: 'b', version: 5 })).toBe(false)
	})

	it('is never replaced by an older text that lands later', () => {
		const { store } = slow()
		store.keep(at('a', 5))
		store.keep(at('a', 4, 'old'))
		expect(store.get('a')?.text).toBe('a at 5')
	})

	it('tells its readers of news only', () => {
		const { store } = slow()
		const heard = vi.fn()
		const stop = store.subscribe(heard)
		store.keep(at('a', 1))
		store.keep(at('a', 1))
		expect(heard).toHaveBeenCalledTimes(1)
		stop()
		store.keep(at('a', 2))
		expect(heard).toHaveBeenCalledTimes(1)
	})
})

describe('cards on screen', () => {
	it('are asked for together, once each', async () => {
		const { store, asked } = slow()
		for (const id of ['a', 'b', 'a']) store.want({ id, version: 1 })
		expect(asked).toEqual([])
		await gathered()
		expect(asked.map(a => a.ids)).toEqual([['a', 'b']])
		store.want({ id: 'a', version: 1 })
		await gathered()
		expect(asked).toHaveLength(1)
		asked[0].answer([at('a', 1), at('b', 1)])
		await gathered()
		store.want({ id: 'b', version: 1 })
		await gathered()
		expect(asked).toHaveLength(1)
	})

	it('go in requests of at most 50, two at a time, the last seen first', async () => {
		const { store, asked } = slow()
		for (const id of ids(130)) store.want({ id, version: 1 })
		await gathered()
		expect(asked.map(a => a.ids)).toEqual([ids(DESCRIPTIONS_PER_REQUEST, 80), ids(DESCRIPTIONS_PER_REQUEST, 30)])
		asked[0].answer([])
		await gathered()
		expect(asked[2].ids).toEqual(ids(30))
	})

	it('are asked for again once the story has changed, even while the older text is on its way', async () => {
		const { store, asked } = slow()
		store.want({ id: 'a', version: 1 })
		await gathered()
		store.want({ id: 'a', version: 2 })
		await gathered()
		expect(asked).toHaveLength(2)
		asked[1].answer([at('a', 2)])
		await gathered()
		asked[0].answer([at('a', 1)])
		await gathered()
		expect(store.get('a')?.version).toBe(2)
	})

	it('fail in silence, and are asked for when seen again', async () => {
		const { store, asked } = slow()
		store.want({ id: 'a', version: 1 })
		await gathered()
		asked[0].fail()
		await gathered()
		expect(store.hasFailed('a')).toBe(false)
		expect(store.get('a')).toBeUndefined()
		store.want({ id: 'a', version: 1 })
		await gathered()
		expect(asked).toHaveLength(2)
	})

	it('are not asked for once the board has gone', async () => {
		const { store, asked } = slow()
		store.want({ id: 'a', version: 1 })
		store.stop()
		await gathered()
		expect(asked).toEqual([])
	})
})

describe('an opened story', () => {
	it('is asked for at once, alone, though a batch with it is on its way', async () => {
		const { store, asked } = slow()
		for (const id of ['a', 'b']) store.want({ id, version: 1 })
		await gathered()
		const loaded = store.load({ id: 'a', version: 1 })
		void store.load({ id: 'a', version: 1 })
		expect(asked.map(a => a.ids)).toEqual([['a', 'b'], ['a']])
		asked[1].answer([at('a', 1)])
		expect(await loaded).toBe(true)
	})

	it('says when its load failed, keeps no text for it, and can be tried again', async () => {
		const { store, asked } = slow()
		const first = store.load({ id: 'a', version: 1 })
		asked[0].fail()
		expect(await first).toBe(false)
		expect(store.hasFailed('a')).toBe(true)
		expect(store.get('a')).toBeUndefined()
		const second = store.load({ id: 'a', version: 1 })
		expect(store.hasFailed('a')).toBe(false)
		asked[1].answer([at('a', 1, '')])
		expect(await second).toBe(true)
		expect(store.get('a')?.text).toBe('')
	})

	it('has failed when the answer leaves it out or is older than the board', async () => {
		const { store, asked } = slow()
		const loaded = [store.load({ id: 'gone', version: 1 }), store.load({ id: 'old', version: 2 })]
		asked[0].answer([])
		asked[1].answer([at('old', 1)])
		expect(await Promise.all(loaded)).toEqual([false, false])
		expect([store.hasFailed('gone'), store.hasFailed('old')]).toEqual([true, true])
		// The board's own copy, or a batch, mends it
		store.keep(at('old', 2))
		expect(store.hasFailed('old')).toBe(false)
	})

	it('forgets the failure once its card has closed', async () => {
		const { store, asked } = slow()
		const loaded = store.load({ id: 'a', version: 1 })
		asked[0].fail()
		await loaded
		store.forgetFailure('a')
		expect(store.hasFailed('a')).toBe(false)
		expect(store.isCurrent({ id: 'a', version: 1 })).toBe(false)
	})

	it('waits for the newest version when it changes on the way', async () => {
		const { store, asked } = slow()
		void store.load({ id: 'a', version: 1 })
		const newest = store.load({ id: 'a', version: 2 })
		asked[0].answer([at('a', 1)])
		await gathered()
		expect(store.hasFailed('a')).toBe(false)
		asked[1].answer([at('a', 2)])
		expect(await newest).toBe(true)
	})
})

describe('stories copied', () => {
	const wanted = (count: number) => ids(count).map(id => ({ id, version: 1 }))

	it('come in requests of at most 50, two at a time, without those already here', async () => {
		const { store, asked } = slow()
		store.keep(at('s0', 1))
		const loaded = store.loadAll(wanted(2_001))
		for (let done = 0; done < 40; done++) {
			await gathered()
			expect(asked).toHaveLength(Math.min(done + 2, 40))
			expect(asked[done].ids).toHaveLength(DESCRIPTIONS_PER_REQUEST)
			asked[done].answer(asked[done].ids.map(id => at(id, 1)))
		}
		expect(await loaded).toBe(true)
		expect(await store.loadAll(wanted(2_001))).toBe(true)
		expect(asked).toHaveLength(40)
	})

	it('take turns with the cards on screen, and an opened story waits for neither', async () => {
		const { store, asked } = slow()
		void store.loadAll(wanted(150))
		store.want({ id: 'seen', version: 1 })
		await gathered()
		expect(asked).toHaveLength(2)
		void store.load({ id: 's149', version: 1 })
		expect(asked[2].ids).toEqual(['s149'])
		asked[0].answer([])
		await gathered()
		expect(asked[3].ids).toHaveLength(DESCRIPTIONS_PER_REQUEST)
		asked[1].answer([])
		await gathered()
		expect(asked[4].ids).toEqual(['seen'])
	})

	it('give up at the first failure, and can be asked for again', async () => {
		const { store, asked } = slow()
		const loaded = store.loadAll(wanted(500))
		asked[0].fail()
		await gathered()
		asked[1].answer(asked[1].ids.map(id => at(id, 1)))
		expect(await loaded).toBe(false)
		expect(asked).toHaveLength(2)
		void store.loadAll(wanted(500))
		expect(asked).toHaveLength(4)
	})
})
