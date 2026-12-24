import { describe, expect, it } from 'vitest'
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

	it('gives a load that was overtaken the later board, for the same address only', async () => {
		const cache = new BoardCache<object>()
		const lands: Array<(board: object) => void> = []
		const slow = () => new Promise<object>(resolve => lands.push(resolve))
		const old = {}
		const saved = {}
		const reload = cache.load('p1', signal, slow, '/p1')
		const done = cache.load('p1', signal, slow, '/p1?view=done')
		expect(await cache.load('p1', signal, async () => saved, '/p1')).toBe(saved)
		lands.forEach(land => land(old))
		expect(await reload).toBe(saved)
		expect(await done).toBe(old)
		const next = {}
		expect(await cache.load('p1', signal, async () => next, '/p1')).toBe(next)
	})

	it('passes on a refusal, and a load the router cancelled', async () => {
		const cache = new BoardCache<object>()
		cache.show('p1', {})
		const gone = response(404)
		await expect(cache.load('p1', signal, () => Promise.reject(gone))).rejects.toBe(gone)
		await expect(cache.load('p1', AbortSignal.abort(), offline)).rejects.toThrow()
	})
})
