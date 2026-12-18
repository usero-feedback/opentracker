import { describe, expect, it } from 'vitest'
import { groupStoriesIntoIterations } from './iteration-planning'
import { computeVelocity, iterationNumberAt, iterationStartDate } from './iterations'
import type { Story, StoryState } from './tracker-db.server'

// Created 22:30 UTC on Mon 1 Dec, which is already Tue 2 Dec in Sydney
const start = new Date('2026-12-01T22:30:00Z')
const day = (n: number, hour = 12) => new Date(Date.UTC(2026, 11, 1 + n, hour))

describe('iteration calendar', () => {
	it('runs in whole UTC days from the creation date, whatever the time of day', () => {
		expect(iterationStartDate(start, 7, 1).toISOString()).toBe('2026-12-01T00:00:00.000Z')
		expect(iterationStartDate(start, 7, 3).toISOString()).toBe('2026-12-15T00:00:00.000Z')
		expect(iterationNumberAt(start, 7, day(0, 1))).toBe(1)
		expect(iterationNumberAt(start, 7, day(6, 23))).toBe(1)
		expect(iterationNumberAt(start, 7, day(7, 0))).toBe(2)
		expect(iterationNumberAt(start, 7, day(-3))).toBe(1)
	})
})

describe('computeVelocity', () => {
	const options = (now: Date) => ({ projectStart: start, lengthDays: 7, now, initialVelocity: 10 })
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
})

describe('groupStoriesIntoIterations', () => {
	let n = 0
	const story = (points: number, state: StoryState = 'unstarted'): Story => ({
		id: `s${++n}`,
		number: n,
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
		blockedReason: null,
		startedAt: null,
		startedBy: null,
		proofUrl: null,
		requestedBy: null,
		requestedById: null,
		owners: [],
		createdAt: start,
		updatedAt: start,
	})
	const options = { velocity: 10, iterationLengthDays: 7, projectStartDate: start, now: day(8) }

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
