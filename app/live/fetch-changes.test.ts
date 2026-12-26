import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fetchRouteData } from './fetch-board'
import { fetchChanges, wholeAnswer } from './fetch-changes'

vi.mock('./fetch-board', () => ({ fetchRouteData: vi.fn() }))

const card = (id: string, more: Record<string, unknown> = {}) => ({
	id,
	number: 1,
	title: 'One',
	type: 'feature',
	state: 'started',
	position: 1,
	points: null,
	labels: [],
	owners: [],
	commentCount: 0,
	acceptedAt: null,
	startedAt: null,
	createdAt: new Date(),
	updatedAt: new Date(),
	...more,
})
const answer = (more: Record<string, unknown> = {}) => ({
	currentStories: [card('a')],
	iceboxStories: [],
	acceptedStories: [],
	unlisted: ['closed'],
	gone: ['gone'],
	descriptions: [],
	labels: [],
	totals: null,
	linked: null,
	reader: { access: 'member', userId: 'ana', signedIn: true },
	iteration: 3,
	...more,
})

describe('an answer', () => {
	it('is taken as it is, whichever way it speaks for each story', () => {
		const whole = answer()
		expect(wholeAnswer(whole, ['a', 'closed', 'gone'])).toBe(whole)
		expect(wholeAnswer(whole, [])).toBe(whole)
	})

	it.each<[string, unknown]>([
		['nothing', null],
		['a page', '<!DOCTYPE html>'],
		['an error', { error: 'D1 is away' }],
		['no list of stories', answer({ iceboxStories: undefined })],
		['a story without its position', answer({ currentStories: [card('a', { position: undefined })] })],
		['dates as text, as from plain JSON', answer({ currentStories: [card('a', { updatedAt: '2026-12-24T00:00:00Z' })] })],
		['no reader, as from an older server', answer({ reader: undefined })],
		['totals without a count', answer({ totals: { velocity: 1, computedVelocity: 1, measured: true } })],
	])('is refused when it is %s', (_, given) => {
		expect(wholeAnswer(given, ['a'])).toBeNull()
	})

	it('is refused when it leaves out a story asked about', () => {
		expect(wholeAnswer(answer(), ['a', 'forgotten'])).toBeNull()
	})
})

describe('asking', () => {
	const { signal } = new AbortController()
	const fetched = vi.mocked(fetchRouteData)
	beforeEach(() => void vi.useFakeTimers())
	afterEach(() => {
		vi.useRealTimers()
		fetched.mockReset()
	})

	it('names the stories, and the one open in the address', async () => {
		fetched.mockResolvedValue(answer())
		expect(await fetchChanges('p1', '?view=icebox&story=7', ['a', 'gone'], signal)).not.toBeNull()
		expect(fetched.mock.calls[0].slice(0, 2)).toEqual([
			'/tracker/p1/changed?id=a&id=gone&story=7',
			'routes/tracker.$projectId_.changed',
		])
	})

	it('comes to nothing when the network fails or it takes too long', async () => {
		fetched.mockRejectedValueOnce(new TypeError('Failed to fetch'))
		expect(await fetchChanges('p1', '', ['a'], signal)).toBeNull()
		fetched.mockImplementationOnce(
			(_, __, stop) => new Promise((_, reject) => stop.addEventListener('abort', () => reject(stop.reason))),
		)
		const hanging = fetchChanges('p1', '', ['a'], signal)
		await vi.advanceTimersByTimeAsync(10_000)
		expect(await hanging).toBeNull()
	})
})
