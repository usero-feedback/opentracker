import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { EarlyBoards } from './early-boards'

const PATH = '/tracker/p1'
const OTHER = '/tracker/p2'

beforeEach(() => void vi.useFakeTimers())
afterEach(() => void vi.useRealTimers())

// Loads that land only when told to
function slow() {
	const signals: AbortSignal[] = []
	const lands: Array<(board: object | null) => void> = []
	const load = (signal: AbortSignal) => {
		signals.push(signal)
		return new Promise<object | null>(resolve => lands.push(resolve))
	}
	return { load, lands, aborted: () => signals.map(s => s.aborted) }
}

describe('a board loaded before its click', () => {
	it('opens once, and is known to have been read early', async () => {
		const early = new EarlyBoards<object>()
		const board = {}
		early.prefetch(PATH, async () => board)
		expect(await early.take(PATH)).toBe(board)
		expect(early.wasEarly(board)).toBe(true)
		expect(early.wasEarly({})).toBe(false)
		expect(await early.take(PATH)).toBeNull()
	})

	it('is joined while it is still on its way', async () => {
		const early = new EarlyBoards<object>()
		const { load, lands } = slow()
		const board = {}
		early.prefetch(PATH, load)
		await vi.advanceTimersByTimeAsync(1_000)
		const taken = early.take(PATH)
		lands[0](board)
		expect(await taken).toBe(board)
	})

	it('counts its age from when it was asked for, landed or not', async () => {
		const early = new EarlyBoards<object>()
		const { load, lands, aborted } = slow()
		early.prefetch(PATH, load)
		await vi.advanceTimersByTimeAsync(4_900)
		early.prefetch(PATH, load)
		expect(aborted()).toEqual([false])
		lands[0]({})
		await vi.advanceTimersByTimeAsync(100)
		expect(await early.take(PATH)).toBeNull()

		early.prefetch(PATH, load)
		await vi.advanceTimersByTimeAsync(5_000)
		expect(await early.take(PATH)).toBeNull()
		expect(aborted()).toEqual([true, true])
	})

	it('is the only one on its way: another replaces it, and opening something else stops it', async () => {
		const early = new EarlyBoards<object>()
		const { load, aborted } = slow()
		early.prefetch(PATH, load)
		early.prefetch(OTHER, load)
		expect(aborted()).toEqual([true, false])
		expect(await early.take(PATH)).toBeNull()
		expect(aborted()).toEqual([true, true])
	})

	it('is gone once the person changes, landed, on its way or already joined', async () => {
		const early = new EarlyBoards<object>()
		early.signedInAs('ann')
		early.prefetch(PATH, async () => ({}))
		await vi.advanceTimersByTimeAsync(0)
		early.signedInAs(null)
		expect(await early.take(PATH)).toBeNull()

		const { load, lands, aborted } = slow()
		early.signedInAs('ann')
		early.prefetch(PATH, load)
		early.signedInAs('ben')
		expect(aborted()).toEqual([true])
		expect(await early.take(PATH)).toBeNull()

		early.prefetch(PATH, load)
		const joined = early.take(PATH)
		early.signedInAs(null)
		lands[1]({})
		expect(await joined).toBeNull()
	})

	it('stays while the same person is signed in', async () => {
		const early = new EarlyBoards<object>()
		early.signedInAs('ann')
		early.prefetch(PATH, async () => ({}))
		early.signedInAs('ann')
		expect(await early.take(PATH)).not.toBeNull()
	})

	it('fails in silence, and can be tried again', async () => {
		const early = new EarlyBoards<object>()
		early.prefetch(PATH, () => Promise.reject(new TypeError('Failed to fetch')))
		expect(await early.take(PATH)).toBeNull()
		early.prefetch(PATH, async () => null)
		await vi.advanceTimersByTimeAsync(0)
		const board = {}
		early.prefetch(PATH, async () => board)
		expect(await early.take(PATH)).toBe(board)
	})

	it('opens as what the click asked for, or not at all', async () => {
		const early = new EarlyBoards<object>()
		const fitted = { story: 5 }
		early.prefetch(PATH, async () => ({}))
		expect(await early.take(PATH, () => fitted)).toBe(fitted)
		expect(early.wasEarly(fitted)).toBe(true)
		early.prefetch(PATH, async () => ({}))
		expect(await early.take(PATH, () => null)).toBeNull()
	})
})
