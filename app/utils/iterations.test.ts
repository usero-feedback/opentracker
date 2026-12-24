import { describe, expect, it } from 'vitest'
import { groupStoriesIntoIterations } from './iteration-planning'
import {
	calendarStart,
	computeVelocity,
	currentLength,
	fixedCalendar,
	isOwnAccept,
	iterationEndDate,
	iterationLengthDays,
	iterationNumberAt,
	iterationStartDate,
	MAX_REPORTED_ITERATIONS,
	replanCalendar,
	reportedIterations,
	startWeekday,
	unclampedIterationAt,
	type IterationCalendar,
} from './iterations'
import { projectCalendar, serializeSchedule } from './project-settings'
import type { Story, StoryState } from './tracker-db.server'

// Created 22:30 UTC on Tue 1 Dec, which is already Wed 2 Dec in Sydney
const start = new Date('2026-12-01T22:30:00Z')
const day = (n: number, hour = 12) => new Date(Date.UTC(2026, 11, 1 + n, hour))
const iso = (date: Date) => date.toISOString().slice(0, 10)
const weekly = fixedCalendar(start, 7)
const MONDAY = 1

describe('iteration calendar', () => {
	it('runs in whole UTC days from the creation date, whatever the time of day', () => {
		expect(iterationStartDate(weekly, 1).toISOString()).toBe('2026-12-01T00:00:00.000Z')
		expect(iterationStartDate(weekly, 3).toISOString()).toBe('2026-12-15T00:00:00.000Z')
		expect(iterationNumberAt(weekly, day(0, 1))).toBe(1)
		expect(iterationNumberAt(weekly, day(6, 23))).toBe(1)
		expect(iterationNumberAt(weekly, day(7, 0))).toBe(2)
		expect(iterationNumberAt(weekly, day(-3))).toBe(1)
	})
})

describe('reportedIterations', () => {
	it('runs from the first to the current iteration, newest ones only past the cap', () => {
		expect(reportedIterations(3, 5)).toEqual([3, 4, 5])
		const capped = reportedIterations(1, 1_000_050)
		expect(capped).toHaveLength(MAX_REPORTED_ITERATIONS)
		expect(capped.at(-1)).toBe(1_000_050)
	})
})

describe('replanCalendar', () => {
	// Iteration 3 runs Tue 15 to Mon 21 Dec; today is Thu 17 Dec
	const today = day(16)

	it('keeps past iterations and their accepts where they were when the length changes', () => {
		const twoWeeks = replanCalendar(weekly, today, 14, 2)
		for (const n of [1, 2]) {
			expect(iterationStartDate(twoWeeks, n)).toEqual(iterationStartDate(weekly, n))
			expect(iterationEndDate(twoWeeks, n)).toEqual(iterationEndDate(weekly, n))
		}
		const accepts = [day(0), day(6), day(9), day(13)]
		expect(accepts.map(at => iterationNumberAt(twoWeeks, at))).toEqual(accepts.map(at => iterationNumberAt(weekly, at)))
	})

	it('stretches the current iteration to the new length and plans the future on it', () => {
		const twoWeeks = replanCalendar(weekly, today, 14, 2)
		expect(iterationNumberAt(twoWeeks, today)).toBe(3)
		expect(iso(iterationStartDate(twoWeeks, 3))).toBe('2026-12-15')
		expect(iso(iterationEndDate(twoWeeks, 3))).toBe('2026-12-28')
		expect(iso(iterationStartDate(twoWeeks, 4))).toBe('2026-12-29')
		expect(iso(iterationStartDate(twoWeeks, 5))).toBe('2027-01-12')
		expect(iterationLengthDays(twoWeeks, 6)).toBe(14)
	})

	it('moves the start weekday from the next iteration on, without shortening this one', () => {
		const mondays = replanCalendar(weekly, today, 7, MONDAY)
		expect(iso(iterationStartDate(mondays, 3))).toBe('2026-12-15')
		// At least a week from Tue 15, then on to the first Monday
		expect(iso(iterationStartDate(mondays, 4))).toBe('2026-12-28')
		expect(iterationLengthDays(mondays, 3)).toBe(13)
		expect(iterationStartDate(mondays, 5).getUTCDay()).toBe(MONDAY)
		expect(startWeekday(mondays, today)).toBe(MONDAY)
	})

	it('ends the current iteration today at the earliest when the new length is shorter than what has passed', () => {
		const fourWeeks = fixedCalendar(start, 28)
		// Day 20 of the first four-week iteration
		const oneWeek = replanCalendar(fourWeeks, day(20), 7, 2)
		expect(iso(iterationEndDate(oneWeek, 1))).toBe('2026-12-21')
		expect(iterationNumberAt(oneWeek, day(21))).toBe(2)
		expect(iterationLengthDays(oneWeek, 2)).toBe(7)
	})

	it('stacks changes: a later change keeps the dates an earlier one gave', () => {
		const twoWeeks = replanCalendar(weekly, today, 14, 2)
		const later = replanCalendar(twoWeeks, day(40), 7, MONDAY)
		for (const n of [1, 2, 3, 4]) expect(iterationStartDate(later, n)).toEqual(iterationStartDate(twoWeeks, n))
		expect(iterationNumberAt(later, day(40))).toBe(iterationNumberAt(twoWeeks, day(40)))
		expect(iterationStartDate(later, iterationNumberAt(later, day(40)) + 1).getUTCDay()).toBe(MONDAY)
	})

	it('changes nothing when the settings are the same', () => {
		expect(replanCalendar(weekly, today, 7, 2)).toEqual(weekly)
	})

	it('keeps imported history before the project start in the first schedule', () => {
		const twoWeeks = replanCalendar(weekly, today, 14, 2)
		expect(unclampedIterationAt(twoWeeks, day(-10))).toBe(unclampedIterationAt(weekly, day(-10)))
	})

	it('keeps the weeks of imported history when the plan changes during iteration 1', () => {
		const before = [day(-1), day(-3), day(-10), day(-40)]
		const weeksOf = (calendar: IterationCalendar) =>
			before.map(at => {
				const n = unclampedIterationAt(calendar, at)
				return [n, iso(iterationStartDate(calendar, n)), iso(iterationEndDate(calendar, n))]
			})
		const twoWeeks = replanCalendar(weekly, day(2), 14, 2)
		const mondays = replanCalendar(weekly, day(2), 7, MONDAY)
		const twice = replanCalendar(mondays, day(3), 21, MONDAY)
		for (const changed of [twoWeeks, mondays, twice]) {
			expect(weeksOf(changed)).toEqual(weeksOf(weekly))
			expect(iterationStartDate(changed, 1)).toEqual(iterationStartDate(weekly, 1))
			expect(calendarStart(changed)).toEqual(calendarStart(weekly))
			expect(isOwnAccept(day(-1), changed)).toBe(false)
			expect(isOwnAccept(day(0), changed)).toBe(true)
			const saved = { createdAt: start, iterationLength: currentLength(changed), iterationSchedule: serializeSchedule(changed) }
			expect(projectCalendar(saved)).toEqual(changed)
		}
		expect(iterationLengthDays(twoWeeks, 1)).toBe(14)
		// Changed back the same day, as if nothing happened
		expect(replanCalendar(twoWeeks, day(2), 7, 2)).toEqual(weekly)
	})

	it('round-trips through the saved schedule', () => {
		const project = { createdAt: start, iterationLength: 14 }
		const twoWeeks = replanCalendar(weekly, today, 14, 2)
		expect(projectCalendar({ ...project, iterationSchedule: serializeSchedule(twoWeeks) })).toEqual(twoWeeks)
		expect(serializeSchedule(weekly)).toBeNull()
		expect(projectCalendar({ ...project, iterationSchedule: 'not json' })).toEqual(fixedCalendar(start, 14))
	})
})

describe('computeVelocity', () => {
	const options = (now: Date) => ({ calendar: weekly, now, initialVelocity: 10 })
	const accepted = (points: number, at: Date) => ({ points, acceptedAt: at })

	it('uses the initial velocity until an iteration with accepted work has completed', () => {
		expect(computeVelocity([], options(day(30)))).toBe(10)
		expect(computeVelocity([accepted(8, day(1))], options(day(2)))).toBe(10)
	})

	it('averages the last 3 completed iterations, ignoring the one in progress', () => {
		const stories = [
			accepted(20, day(1)), // iteration 1, outside the window
			accepted(4, day(8)), // 2
			accepted(2, day(9)), // 2
			accepted(3, day(15)), // 3
			accepted(9, day(22)), // 4
			accepted(50, day(29)), // 5, in progress
		]
		expect(computeVelocity(stories, options(day(30)))).toBe(6) // (6 + 3 + 9) / 3
	})

	it('ignores accepts from before the project started, such as imported history', () => {
		const imported = [accepted(40, day(-20)), accepted(40, day(-10))]
		expect(computeVelocity(imported, options(day(30)))).toBe(10)
		expect(computeVelocity([...imported, accepted(6, day(8))], options(day(15)))).toBe(6)
	})

	it('counts empty iterations once work has been accepted, and never drops below 1', () => {
		expect(computeVelocity([accepted(6, day(1))], options(day(15)))).toBe(3) // (6 + 0) / 2
		expect(computeVelocity([accepted(1, day(43))], options(day(60)))).toBe(1) // (0 + 1 + 0) / 3
	})

	it('falls back to the initial velocity when the last 3 completed iterations had no accepts', () => {
		const dormant = [accepted(30, day(1)), accepted(30, day(8))]
		expect(computeVelocity(dormant, options(day(60)))).toBe(10)
		expect(computeVelocity([...dormant, accepted(0, day(50))], options(day(60)))).toBe(1)
	})

	it("averages over the project's window of 1 to 4 iterations", () => {
		// Iterations 2 to 5 accept 8, 4, 2, 6; iteration 6 is in progress
		const stories = [accepted(8, day(8)), accepted(4, day(15)), accepted(2, day(22)), accepted(6, day(29))]
		const at = (window: number) => computeVelocity(stories, { ...options(day(36)), window })
		expect([1, 2, 3, 4].map(at)).toEqual([6, 4, 4, 5])
	})

	it('counts an iteration stretched by a length change as one iteration', () => {
		const twoWeeks = replanCalendar(weekly, day(16), 14, 2)
		// Iteration 3 now runs 15 to 28 Dec
		const stories = [accepted(5, day(15)), accepted(5, day(25))]
		expect(computeVelocity(stories, { calendar: twoWeeks, now: day(30), initialVelocity: 1, window: 1 })).toBe(10)
	})
})

describe('groupStoriesIntoIterations', () => {
	let n = 0
	const story = (points: number, state: StoryState = 'unstarted'): Story => ({
		id: `s${++n}`,
		number: n,
		pivotalId: null,
		title: `Story ${n}`,
		description: '',
		type: 'feature',
		state,
		points,
		labels: [],
		commentCount: 0,
		priority: false,
		iteration: 1,
		position: n,
		deadline: null,
		acceptedAt: null,
		finishedAt: null,
		blockedReason: null,
		startedAt: null,
		startedBy: null,
		startedByPerson: null,
		startedByEmail: null,
		proofUrl: null,
		requestedBy: null,
		requestedByEmail: null,
		requestedById: null,
		owners: [],
		createdAt: start,
		updatedAt: start,
	})
	const options = { velocity: 10, calendar: fixedCalendar(start, 7), now: day(8) }

	it('counts points accepted this iteration toward its capacity and header', () => {
		const stories = [story(4), story(4)]
		const [current, next] = groupStoriesIntoIterations(stories, { ...options, acceptedPoints: 8 })
		expect(current).toMatchObject({ index: 2, isCurrent: true, acceptedPoints: 8, totalPoints: 8 })
		expect(current.stories).toEqual([])
		expect(next.stories).toEqual(stories)
	})

	it('keeps work in progress in the current iteration even past velocity', () => {
		const started = [story(8, 'started'), story(8, 'finished')]
		const unstarted = story(1)
		const [current, next] = groupStoriesIntoIterations([...started, unstarted], options)
		expect(current.stories).toEqual(started)
		expect(current.totalPoints).toBe(16)
		expect(next.stories).toEqual([unstarted])
	})

	it('never pushes work in progress out of Current when an unstarted story is dragged above it (audit B1)', () => {
		const invoice = story(4, 'started')
		const search = story(1) // dropped between Invoice and Invite
		const invite = story(2, 'finished')
		const darkMode = story(8, 'rejected')
		const csv = story(1, 'rejected')
		const audit = story(4)
		const groups = groupStoriesIntoIterations([invoice, search, invite, darkMode, csv, audit], { ...options, velocity: 4 })
		expect(groups.map(g => g.stories)).toEqual([[invoice, invite, darkMode, csv], [search], [audit]])
		expect(groups[0]).toMatchObject({ isCurrent: true, totalPoints: 15 })
	})

	it('fills what work in progress leaves with unstarted stories, in priority order, shown below the work in progress', () => {
		const first = story(2) // stored above the started story, as older boards can have it
		const started = story(4, 'started')
		const second = story(2)
		const third = story(4)
		const [current, next] = groupStoriesIntoIterations([first, started, second, third], { ...options, velocity: 8 })
		expect(current.stories).toEqual([started, first, second])
		expect(next.stories).toEqual([third])
	})

	it('keeps priority order once an unstarted story overflows, even if a later one would fit', () => {
		const started = story(3, 'delivered')
		const big = story(4)
		const small = story(1)
		const [current, next] = groupStoriesIntoIterations([started, big, small], { ...options, velocity: 4 })
		expect(current.stories).toEqual([started])
		expect(next.stories).toEqual([big])
		expect(groupStoriesIntoIterations([started, big, small], { ...options, velocity: 4 })[2].stories).toEqual([small])
	})

	it('shows the current iteration when everything in it is accepted', () => {
		const groups = groupStoriesIntoIterations([], { ...options, acceptedPoints: 3 })
		expect(groups).toHaveLength(1)
		expect(groups[0]).toMatchObject({ isCurrent: true, acceptedPoints: 3, totalPoints: 3 })
		expect(groupStoriesIntoIterations([], options)).toEqual([])
	})
})
