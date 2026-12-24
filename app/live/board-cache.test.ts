import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { BoardCache, isPassing } from './board-cache'

const signal = new AbortController().signal
const offline = () => Promise.reject(new TypeError('Failed to fetch'))
const response = (status: number) => ({ status, statusText: '', internal: false, data: null })

describe('isPassing', () => {
	it('keeps the board through network and server errors, not through a refusal or a redirect', () => {
		expect(isPassing(new TypeError('Failed to fetch'))).toBe(true)
		expect(isPassing(response(503))).toBe(true)
		expect(isPassing(response(404))).toBe(false)
		expect(isPassing(new Response(null, { status: 302 }))).toBe(false)
	})
})

describe('BoardCache', () => {
	it('lets the first load fail', async () => {
		await expect(new BoardCache<object>().load('p1', signal, offline)).rejects.toThrow('Failed to fetch')
	})

	it('hands back the very board on screen when a reload fails, and waits before the next try', async () => {
		const cache = new BoardCache<object>()
		const board = { stories: 3 }
		cache.show('p1', board)
		expect(await cache.load('p1', signal, offline)).toBe(board)
		expect(cache.retryIn()).toBeGreaterThan(0)
		await cache.load('p1', signal, async () => ({ stories: 4 }))
		expect(cache.retryIn()).toBe(0)
	})

	it('never shows one project’s board for another, or after it has closed', async () => {
		const cache = new BoardCache<object>()
		cache.show('p1', {})
		await expect(cache.load('p2', signal, offline)).rejects.toThrow()
		cache.leave()
		await expect(cache.load('p1', signal, offline)).rejects.toThrow()
	})

	it('passes on a refusal, and a load the router cancelled', async () => {
		const cache = new BoardCache<object>()
		cache.show('p1', {})
		const gone = response(404)
		await expect(cache.load('p1', signal, () => Promise.reject(gone))).rejects.toBe(gone)
		await expect(cache.load('p1', AbortSignal.abort(), offline)).rejects.toThrow()
	})
})

describe('a board loaded before its click', () => {
	beforeEach(() => void vi.useFakeTimers())
	afterEach(() => void vi.useRealTimers())

	it('opens once, and is known to have been read early', async () => {
		const cache = new BoardCache<object>()
		const board = {}
		cache.prefetch('/p1', async () => board)
		expect(await cache.takeEarly('/p1')).toBe(board)
		expect(cache.wasEarly(board)).toBe(true)
		expect(cache.wasEarly({})).toBe(false)
		expect(await cache.takeEarly('/p1')).toBeNull()
	})

	it('is joined while it is still on its way', async () => {
		const cache = new BoardCache<object>()
		const board = {}
		let land = (_: object) => {}
		cache.prefetch('/p1', () => new Promise(resolve => (land = resolve)))
		await vi.advanceTimersByTimeAsync(20_000)
		const taken = cache.takeEarly('/p1')
		land(board)
		expect(await taken).toBe(board)
	})

	it('is dropped after a few seconds, and the next hover loads it again', async () => {
		const cache = new BoardCache<object>()
		const load = vi.fn(async () => ({}))
		cache.prefetch('/p1', load)
		await vi.advanceTimersByTimeAsync(4_000)
		cache.prefetch('/p1', load)
		expect(load).toHaveBeenCalledTimes(1)
		await vi.advanceTimersByTimeAsync(1_000)
		cache.prefetch('/p1', load)
		expect(load).toHaveBeenCalledTimes(2)
		await vi.advanceTimersByTimeAsync(5_000)
		expect(await cache.takeEarly('/p1')).toBeNull()
	})

	it('is the only one on its way: another replaces it, and opening something else stops it', async () => {
		const cache = new BoardCache<object>()
		const signals: AbortSignal[] = []
		const hang = (signal: AbortSignal) => {
			signals.push(signal)
			return new Promise<object>(() => {})
		}
		cache.prefetch('/p1', hang)
		cache.prefetch('/p2', hang)
		expect(signals.map(s => s.aborted)).toEqual([true, false])
		expect(await cache.takeEarly('/p1')).toBeNull()
		expect(signals.map(s => s.aborted)).toEqual([true, true])
	})

	it('fails in silence, and can be tried again', async () => {
		const cache = new BoardCache<object>()
		cache.prefetch('/p1', offline)
		expect(await cache.takeEarly('/p1')).toBeNull()
		cache.prefetch('/p1', async () => null)
		await vi.advanceTimersByTimeAsync(0)
		const board = {}
		cache.prefetch('/p1', async () => board)
		expect(await cache.takeEarly('/p1')).toBe(board)
	})
})
