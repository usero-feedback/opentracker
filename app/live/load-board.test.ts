import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { BoardChanges, Story, TrackerLoaderData } from '~/components/tracker/types'
import { reportDrift } from './board-drift'
import { fetchChanges } from './fetch-changes'
import { FULL_LOAD_EVERY_MS, HeardChanges } from './heard-changes'
import { loadBoard } from './load-board'

vi.mock('./fetch-changes', () => ({ fetchChanges: vi.fn() }))
vi.mock(import('./board-drift'), async original => ({ ...(await original()), reportDrift: vi.fn() }))

const card = (id: string, title = id) =>
	({ id, number: Number(id), title, state: 'unstarted', position: Number(id), updatedAt: new Date(0) }) as Story

const boardOf = (lastChange: number, currentStories: Story[], more: Partial<TrackerLoaderData> = {}) =>
	({
		currentStories,
		iceboxStories: [],
		acceptedStories: [],
		epics: [],
		labels: [],
		people: [],
		stats: { currentCount: currentStories.length, iceboxCount: 0, doneCount: 0 },
		project: { name: 'Acme' },
		linkedStory: null,
		access: 'member',
		signedIn: true,
		me: null,
		iteration: 3,
		lastChange,
		...more,
	}) as unknown as TrackerLoaderData

const answerWith = (currentStories: Story[]): BoardChanges => ({
	currentStories,
	iceboxStories: [],
	acceptedStories: [],
	unlisted: [],
	gone: [],
	descriptions: [{ id: '1', version: 5, text: 'Words' }],
	labels: [],
	totals: null,
	linked: null,
	reader: { access: 'member', userId: null, signedIn: true },
	iteration: 3,
})

const asks = vi.mocked(fetchChanges)
const report = vi.mocked(reportDrift)
let heard: HeardChanges
let loadFully: ReturnType<typeof vi.fn<() => Promise<TrackerLoaderData>>>
let keepDescriptions: ReturnType<typeof vi.fn<() => void>>
const load = (shown: TrackerLoaderData | null, search = '', signal = new AbortController().signal) =>
	loadBoard({ projectId: 'p1', search, signal, heard, shown, loadFully, keepDescriptions })

beforeEach(() => {
	vi.useFakeTimers()
	vi.clearAllMocks()
	asks.mockReset()
	heard = new HeardChanges()
	loadFully = vi.fn(async () => boardOf(42, [card('1', 'New')]))
	keepDescriptions = vi.fn()
})
afterEach(() => void vi.useRealTimers())

describe('a board that owes named stories', () => {
	it('asks for those alone, keeps their descriptions, and then owes nothing', async () => {
		const shown = boardOf(41, [card('1', 'Old'), card('2')])
		heard.hear({ n: 42, stories: ['1'] })
		asks.mockResolvedValue(answerWith([card('1', 'New')]))
		const board = await load(shown, '?story=2')
		expect(asks.mock.calls[0].slice(0, 3)).toEqual(['p1', '?story=2', ['1']])
		expect(board.currentStories.map(s => s.title)).toEqual(['New', '2'])
		expect(keepDescriptions).toHaveBeenCalledWith([{ id: '1', version: 5, text: 'Words' }])
		expect(heard.owedBy(board)).toBeNull()
		expect(loadFully).not.toHaveBeenCalled()
	})

	it('loads in full, and owes nothing after, when no whole answer comes', async () => {
		heard.hear({ n: 42, stories: ['1'] })
		asks.mockResolvedValue(null)
		const board = await load(boardOf(41, [card('1')]))
		expect(loadFully).toHaveBeenCalledTimes(1)
		expect(keepDescriptions).not.toHaveBeenCalled()
		expect(heard.owedBy(board)).toBeNull()
	})

	it('loads in full when the answer can’t be merged', async () => {
		heard.hear({ n: 42, stories: ['1'] })
		asks.mockResolvedValue({ ...answerWith([card('1')]), iteration: 4 })
		await load(boardOf(41, [card('1')]))
		expect(loadFully).toHaveBeenCalledTimes(1)
		expect(keepDescriptions).not.toHaveBeenCalled()
	})

	it('asks nothing more for a load the router cancelled', async () => {
		const stop = new AbortController()
		heard.hear({ n: 42, stories: ['1'] })
		asks.mockImplementation(async () => {
			stop.abort()
			return null
		})
		await expect(load(boardOf(41, [card('1')]), '', stop.signal)).rejects.toThrow()
		expect(loadFully).not.toHaveBeenCalled()
	})

	it('still owes the full load that became due while it asked', async () => {
		heard.hear({ n: 42, stories: ['1'] })
		asks.mockImplementation(async () => {
			heard.missed()
			return answerWith([card('1')])
		})
		expect(heard.owedBy(await load(boardOf(41, [card('1')])))).toBe('everything')
	})
})

describe('a full load at once', () => {
	const shown = () => boardOf(41, [card('1')])

	it.each<[string, () => TrackerLoaderData | null, string]>([
		['the first board', () => null, ''],
		['an own save, or a view that needs more: nothing heard is owed', shown, ''],
		['a gap in the numbers', () => (heard.hear({ n: 43, stories: ['1'] }), shown()), ''],
		['a change to everything', () => (heard.hear({ n: 42 }), shown()), ''],
		['a socket that was away', () => (heard.hear({ n: 42, stories: ['1'] }), heard.missed(), shown()), ''],
		['Done', () => (heard.hear({ n: 42, stories: ['1'] }), shown()), '?view=done'],
		['Epics', () => (heard.hear({ n: 42, stories: ['1'] }), shown()), '?view=epics'],
		['an open epic', () => (heard.hear({ n: 42, stories: ['1'] }), shown()), '?epic=e1'],
		['a story it doesn’t have', () => (heard.hear({ n: 42, stories: ['1'] }), shown()), '?story=9'],
	])('is what %s gets', async (_, before, search) => {
		await load(before(), search)
		expect(asks).not.toHaveBeenCalled()
		expect(loadFully).toHaveBeenCalledTimes(1)
	})
})

it('a full load that something happened during is owed once more', async () => {
	heard.missed()
	loadFully.mockImplementation(async () => {
		heard.missed()
		return boardOf(42, [card('1')])
	})
	const board = await load(boardOf(41, [card('1')]))
	expect(heard.owedBy(board)).toBe('everything')
	loadFully.mockResolvedValue(boardOf(42, [card('1')]))
	expect(heard.owedBy(await load(board))).toBeNull()
})

describe('the 15-minute load', () => {
	const DUE = FULL_LOAD_EVERY_MS

	async function patched() {
		heard.hear({ n: 42, stories: ['1'] })
		asks.mockResolvedValue(answerWith([card('1', 'Wrong')]))
		return load(boardOf(41, [card('1', 'Old')]))
	}

	it('reports a patched board that was wrong, once things have settled', async () => {
		const board = await patched()
		vi.advanceTimersByTime(DUE)
		expect(heard.isDue(board, 3)).toBe(true)
		await load(board)
		expect(report).not.toHaveBeenCalled()
		vi.advanceTimersByTime(10_000)
		expect(report).toHaveBeenCalledWith('p1', { fields: ['story.title'], changed: 1, extra: 0, missing: 0 })
	})

	it('reports a story still open that is gone, at the address the page is at', async () => {
		const open = { closedStory: card('9'), linkedNumber: 9, openDescription: null }
		const gone = { closedStory: null, linkedNumber: null, openDescription: null, missingStory: { number: 9, existed: true } }
		heard.hear({ n: 42, stories: ['1'] })
		asks.mockResolvedValue(answerWith([card('1')]))
		const board = await load(boardOf(41, [card('1')], open), '?story=9')
		vi.advanceTimersByTime(DUE)
		heard.isDue(board, 3)
		loadFully.mockResolvedValue(boardOf(42, board.currentStories, gone))
		await load(board, '?story=9')
		vi.advanceTimersByTime(10_000)
		expect(report).toHaveBeenCalledWith('p1', expect.objectContaining({ fields: ['board.open', 'board.missingStory'], extra: 1 }))
	})

	it('says nothing when it was right, or was never patched', async () => {
		const board = await patched()
		vi.advanceTimersByTime(DUE)
		heard.isDue(board, 3)
		loadFully.mockResolvedValue(boardOf(42, [card('1', 'Wrong')]))
		await load(board)

		const whole = boardOf(42, [card('1', 'Not patched')])
		heard = new HeardChanges()
		vi.advanceTimersByTime(DUE)
		expect(heard.isDue(whole, 3)).toBe(true)
		loadFully.mockResolvedValue(boardOf(42, [card('1', 'New')]))
		await load(whole)
		vi.advanceTimersByTime(60_000)
		expect(report).not.toHaveBeenCalled()
	})

	it.each<[string, (h: HeardChanges) => void]>([
		['a change is heard', h => h.hear({ n: 43, stories: ['1'] })],
		['this tab saves something', h => h.missed()],
	])('says nothing when %s before, during or just after it', async (_, happens) => {
		for (const when of ['before', 'during', 'after'] as const) {
			heard = new HeardChanges()
			const board = await patched()
			vi.advanceTimersByTime(DUE)
			heard.isDue(board, 3)
			if (when === 'before') happens(heard)
			loadFully.mockImplementation(async () => {
				if (when === 'during') happens(heard)
				return boardOf(42, [card('1', 'New')])
			})
			await load(board)
			if (when === 'after') happens(heard)
			vi.advanceTimersByTime(60_000)
			expect(report, when).not.toHaveBeenCalled()
		}
	})
})
