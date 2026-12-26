import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Story, TrackerLoaderData } from '~/components/tracker/types'
import { DRIFT_REPORT_MAX_BYTES, driftBetween, DriftReport, reportDrift } from './board-drift'

const card = (number: number, more: Partial<Story> = {}) =>
	({ id: `s${number}`, number, title: `Secret ${number}`, updatedAt: new Date(number), labels: [], ...more }) as Story

const board = (more: Partial<TrackerLoaderData> = {}) =>
	({
		currentStories: [card(1), card(2)],
		iceboxStories: [card(3)],
		acceptedStories: [],
		epics: [{ id: 'e1', name: 'Launch', progress: { stories: 1 } }],
		labels: [],
		people: [],
		stats: { currentCount: 2, iceboxCount: 1, doneCount: 0 },
		project: { name: 'Acme', velocity: 7 },
		access: 'member',
		signedIn: true,
		me: null,
		iteration: 3,
		lastChange: 42,
		...more,
	}) as unknown as TrackerLoaderData

describe('two boards', () => {
	it('are the same by value, whatever the epics’ progress and the story open', () => {
		const epics = [{ id: 'e1', name: 'Launch', progress: { stories: 9 } }] as unknown as TrackerLoaderData['epics']
		expect(driftBetween(board(), board({ epics, linkedNumber: 1 }))).toBeNull()
		// Left out and undefined are the same thing to a card
		expect(driftBetween(board({ iceboxStories: [card(3, { blockers: undefined })] }), board())).toBeNull()
	})

	it.each<[string, Partial<TrackerLoaderData>]>([
		['of different changes', { lastChange: 43 }],
		['of different iterations', { iteration: 4 }],
		['for different people', { access: 'viewer' }],
	])('%s are never compared', (_, more) => {
		expect(driftBetween(board(), board({ currentStories: [], ...more }))).toBeNull()
	})

	it('differ in fields that are named, and stories that are counted', () => {
		const fresh = board({
			currentStories: [card(1, { title: 'Private', updatedAt: new Date(99) }), card(4)],
			project: { ...board().project, velocity: 8 },
		})
		const drift = driftBetween(board(), fresh)
		expect(drift).toEqual({ fields: ['board.project', 'story.title', 'story.updatedAt'], changed: 1, extra: 1, missing: 1 })
		expect(JSON.stringify(drift)).not.toMatch(/Secret|Private|Acme/)
		expect(DriftReport.safeParse(drift).success).toBe(true)
	})

	it('differ in order alone, or in the list a story is on', () => {
		const order = { fields: ['board.order'], changed: 0, extra: 0, missing: 0 }
		expect(driftBetween(board(), board({ currentStories: [card(2), card(1)] }))).toEqual(order)
		expect(driftBetween(board(), board({ currentStories: [card(1), card(2), card(3)], iceboxStories: [] }))).toEqual(order)
	})
})

describe('the report', () => {
	afterEach(() => void vi.unstubAllGlobals())

	it('fits in what the server takes, with every field wrong', () => {
		const shape: unknown = DriftReport.shape.fields.element.options
		const report = JSON.stringify({ fields: shape, changed: 100_000, extra: 100_000, missing: 100_000 })
		// A browser adds a few hundred bytes around it
		expect(report.length).toBeLessThan(DRIFT_REPORT_MAX_BYTES / 4)
	})

	it('goes out once for each project, and a failure is nobody’s problem', async () => {
		const sent = vi.fn(async () => Promise.reject(new TypeError('Failed to fetch')))
		vi.stubGlobal('fetch', sent)
		const report = { fields: ['story.title'], changed: 1, extra: 0, missing: 0 }
		for (const project of ['p1', 'p1', 'p2']) reportDrift(project, report)
		expect(sent.mock.calls.map(([url]: unknown[]) => url)).toEqual(['/tracker/p1/drift', '/tracker/p2/drift'])
	})
})
