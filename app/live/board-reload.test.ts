import { describe, expect, it } from 'vitest'
import { boardActivity, PendingReload, type FetcherLike } from './board-reload'

const save = (state: FetcherLike['state'], data?: unknown): FetcherLike => ({ state, formMethod: 'POST', data })
const READ: FetcherLike = { state: 'loading' }
const activity = (...fetchers: FetcherLike[]) => boardActivity({ navigation: 'idle', revalidation: 'idle', fetchers })
const IDLE = { loading: false, busy: false }

describe('boardActivity', () => {
	it('ignores reads: the comments and history an open card loads', () => {
		expect(activity(READ, READ)).toEqual(IDLE)
	})

	it('waits for a save, and counts the reload after it as a load', () => {
		expect(activity(save('submitting'))).toEqual({ loading: false, busy: true })
		expect(activity(READ, save('loading'))).toEqual({ loading: true, busy: true })
	})

	it('does not count a save that never reached the server as a load', () => {
		expect(activity(save('loading', { error: 'Not saved', unsent: true }))).toEqual({ loading: false, busy: true })
	})

	it('counts navigations and revalidations', () => {
		expect(boardActivity({ navigation: 'loading', revalidation: 'idle', fetchers: [] })).toEqual({ loading: true, busy: true })
		expect(boardActivity({ navigation: 'idle', revalidation: 'loading', fetchers: [] })).toEqual({ loading: true, busy: true })
		expect(boardActivity({ navigation: 'submitting', revalidation: 'idle', fetchers: [] })).toEqual({
			loading: false,
			busy: true,
		})
	})
})

describe('PendingReload', () => {
	const before = { board: 1 }
	const after = { board: 2 }

	it('lets a load that starts after the change cover it', () => {
		const reload = new PendingReload()
		reload.changed()
		reload.loadStarted(before)
		reload.loadEnded(after, true)
		expect(reload.pending).toBe(false)
	})

	it('owes nothing new after a navigation that fetched nothing, and forgets nothing it already owed', () => {
		const reload = new PendingReload()
		reload.loadStarted(before)
		reload.loadEnded(before, false)
		expect(reload.pending).toBe(false)
		reload.changed()
		reload.loadStarted(before)
		reload.loadEnded(before, false)
		expect(reload.pending).toBe(true)
	})

	it('keeps a change that arrives while a load is already running', () => {
		const reload = new PendingReload()
		reload.loadStarted(before)
		reload.changed()
		reload.loadEnded(after, true)
		expect(reload.pending).toBe(true)
	})

	it('owes a reload when the load was cancelled and the board data never changed', () => {
		const reload = new PendingReload()
		reload.changed()
		reload.loadStarted(before)
		reload.loadEnded(before, true)
		expect(reload.pending).toBe(true)
	})
})
