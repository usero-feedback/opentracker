import { describe, expect, it } from 'vitest'
import { DONE_LIMIT_MAX, doneWindow, parseDoneLimit, pointsOfIterations } from './done-window'
import { fixedCalendar, iterationStartDate, replanCalendar, unclampedIterationAt } from './iterations'

const DAY = 24 * 60 * 60 * 1000
const calendar = fixedCalendar(new Date('2026-01-05T00:00:00Z'), 7)
// Iteration 41
const now = new Date('2026-10-14T12:00:00Z')

/** This many accepted in each iteration, by number. */
const rows = (sizes: Record<number, number>, cal = calendar) =>
	Object.entries(sizes).flatMap(([n, size]) =>
		Array.from({ length: size }, () => ({ acceptedAt: new Date(iterationStartDate(cal, Number(n)).getTime() + DAY), points: 1 })),
	)
const windowOf = (sizes: Record<number, number>, limit = 200) => doneWindow(rows(sizes), { calendar, now, limit })
const all = { from: null, since: undefined, newest: undefined, hidden: 0 }

describe('doneWindow', () => {
	it('sends everything up to the limit', () => {
		expect(windowOf({})).toEqual(all)
		expect(windowOf({ 41: 3, 2: 5 })).toEqual(all)
		expect(windowOf({ 41: 100, 2: 100 })).toEqual(all)
	})

	it('stops at the iteration that reaches the limit, whole', () => {
		expect(windowOf({ 41: 100, 40: 100, 39: 1 })).toEqual({
			from: 40,
			since: iterationStartDate(calendar, 40),
			newest: undefined,
			hidden: 1,
		})
		expect(windowOf({ 41: 60, 38: 60, 30: 60, 29: 60, 28: 60 })).toMatchObject({ from: 29, newest: undefined, hidden: 60 })
	})

	it('sends everything when the last iteration is the one that reaches the limit', () => {
		expect(windowOf({ 41: 150, 2: 100 })).toEqual(all)
	})

	it('goes back past the project’s start', () => {
		expect(windowOf({ 1: 150, 0: 40, [-3]: 40, [-9]: 5 })).toMatchObject({
			from: -3,
			since: iterationStartDate(calendar, -3),
			hidden: 5,
		})
	})

	it('cuts inside an iteration too big to send whole', () => {
		expect(windowOf({ 41: 10, 20: 5000, 19: 30 })).toMatchObject({ from: 20, newest: 200, hidden: 4840 })
		expect(windowOf({ 41: 10, 20: 5000, 19: 30 }, 400)).toMatchObject({ from: 20, newest: 400, hidden: 4640 })
	})

	it('adds at least 200 stories, or all that are left, each time it is asked for 200 past what is loaded', () => {
		const boards: Array<Record<number, number>> = [
			{ 41: 900, 40: 300, 39: 500 },
			{ 40: 199, 39: 200, 38: 300, 37: 50 },
			{ 41: 10, 20: 5000, 19: 30 },
		]
		for (const sizes of boards) {
			const total = Object.values(sizes).reduce((sum, size) => sum + size, 0)
			let loaded = total - windowOf(sizes).hidden
			while (loaded < total) {
				const next = total - windowOf(sizes, parseDoneLimit(String(loaded + 200))).hidden
				expect(next - loaded).toBeGreaterThanOrEqual(Math.min(200, total - loaded))
				loaded = next
			}
		}
	})

	it('shows more for every larger limit', () => {
		const boards: Array<Record<number, number>> = [{ 40: 199, 39: 201, 38: 300 }, { 40: 199, 39: 200, 38: 300 }, { 40: 5000 }]
		for (const sizes of boards) {
			let hidden = Infinity
			for (let limit = 200; hidden > 0; limit += 200) {
				const next = windowOf(sizes, limit).hidden
				expect(next).toBeLessThan(hidden)
				hidden = next
			}
		}
	})

	it('never cuts the current iteration, whose stories the board counts', () => {
		expect(windowOf({ 41: 900, 40: 5 })).toMatchObject({ from: 41, newest: undefined, hidden: 5 })
	})

	it('keeps the current iteration when later dates alone reach the limit', () => {
		expect(windowOf({ 43: 250, 41: 7, 40: 5 })).toMatchObject({ from: 41, hidden: 5 })
	})

	it('follows a schedule change', () => {
		const changed = replanCalendar(calendar, new Date('2026-09-02T00:00:00Z'), 14, 1)
		const late = unclampedIterationAt(changed, now)
		const stories = rows({ [late]: 150, [late - 1]: 60, 3: 60, 2: 60 }, changed)
		const window = doneWindow(stories, { calendar: changed, now, limit: 200 })
		expect(window).toMatchObject({ from: late - 1, since: iterationStartDate(changed, late - 1), hidden: 120 })
		expect(stories.filter(s => window.since && s.acceptedAt >= window.since)).toHaveLength(210)
		expect(doneWindow(stories, { calendar: changed, now, limit: 270 })).toMatchObject({ from: 3, hidden: 60 })
	})
})

describe('pointsOfIterations', () => {
	it('adds up every story, sent or not', () => {
		expect(pointsOfIterations(rows({ 20: 5000, 19: 3, [-3]: 2 }), calendar, [20, -3])).toEqual({ 20: 5000, [-3]: 2 })
	})
})

describe('parseDoneLimit', () => {
	it('takes steps of 200, within a cap', () => {
		expect([null, '', '-5', 'abc', '0', '1', '200'].map(parseDoneLimit)).toEqual(Array(7).fill(200))
		expect(parseDoneLimit('201')).toBe(400)
		expect(parseDoneLimit('9'.repeat(400))).toBe(DONE_LIMIT_MAX)
	})
})
