import { describe, expect, it } from 'vitest'
import { jsonToFormData } from '~/utils/deserialise'
import { boardActivity, PendingReload, type FetcherLike } from './board-reload'

const submission = (state: FetcherLike['state'], type: string, data?: unknown): FetcherLike => ({
	state,
	formMethod: 'POST',
	formData: jsonToFormData({ type }),
	data,
})
const activity = (...fetchers: FetcherLike[]) => boardActivity({ navigation: 'idle', revalidation: 'idle', fetchers })
const IDLE = { loading: false, busy: false }

describe('boardActivity', () => {
	it('ignores reads: opening a card, and the history it loads', () => {
		expect(activity(submission('submitting', 'getComments'), submission('loading', 'getComments'))).toEqual(IDLE)
		expect(activity({ state: 'loading' })).toEqual(IDLE)
	})

	it('waits for a save, and counts the reload after it as a load', () => {
		expect(activity(submission('submitting', 'update'))).toEqual({ loading: false, busy: true })
		expect(activity(submission('loading', 'getComments'), submission('loading', 'update'))).toEqual({ loading: true, busy: true })
	})

	it('does not count a save that never reached the server as a load', () => {
		expect(activity(submission('loading', 'update', { error: 'Not saved', unsent: true }))).toEqual({
			loading: false,
			busy: true,
		})
	})

	it('treats a form it cannot read as a save', () => {
		expect(activity({ state: 'submitting', formMethod: 'POST', formData: new FormData() }).busy).toBe(true)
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
		reload.loadEnded(after)
		expect(reload.pending).toBe(false)
	})

	it('keeps a change that arrives while a load is already running', () => {
		const reload = new PendingReload()
		reload.loadStarted(before)
		reload.changed()
		reload.loadEnded(after)
		expect(reload.pending).toBe(true)
	})

	it('owes a reload when the load was cancelled and the board data never changed', () => {
		const reload = new PendingReload()
		reload.changed()
		reload.loadStarted(before)
		reload.loadEnded(before)
		expect(reload.pending).toBe(true)
	})
})
