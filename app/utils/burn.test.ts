import { describe, expect, it } from 'vitest'
import { burndownSeries, burnupSeries, nextReleaseScope, type BurnStory } from './burn'
import { fixedCalendar } from './iterations'

// Created 22:30 UTC on Mon 1 Dec, which is already Tue 2 Dec in Sydney; iterations are UTC days from 1 Dec
const start = new Date('2026-12-01T22:30:00Z')
const day = (n: number, hour = 12) => new Date(Date.UTC(2026, 11, 1 + n, hour))
const story = (points: number | null, createdAt: Date, acceptedAt: Date | null = null): BurnStory => ({
	points,
	createdAt,
	acceptedAt,
})

describe('burndownSeries', () => {
	const options = (now: Date) => ({ calendar: fixedCalendar(start, 7), now })
	const remaining = (stories: BurnStory[], now: Date) => burndownSeries(stories, options(now)).points.map(p => p.remaining)

	it('starts at the committed points and steps down on the day each story is accepted', () => {
		// Iteration 2 runs 8 to 14 Dec; now is 11 Dec, its fourth day
		const stories = [story(3, day(2)), story(2, day(3), day(8, 9)), story(5, day(5), day(10, 23)), story(1, day(6))]
		const burn = burndownSeries(stories, options(day(10, 15)))
		expect(burn.iteration).toBe(2)
		expect(burn.startDate.toISOString()).toBe('2026-12-08T00:00:00.000Z')
		expect(burn.committed).toBe(11)
		expect(burn.scope).toBe(11)
		expect(burn.remaining).toBe(4)
		expect(burn.points.map(p => p.remaining)).toEqual([11, 11, 9, 9, 4, null, null, null])
	})

	it('draws the ideal line from the committed points to zero on the last day', () => {
		const burn = burndownSeries([story(7, day(0)), story(7, day(1))], options(day(8)))
		expect(burn.points.map(p => p.ideal)).toEqual([14, 12, 10, 8, 6, 4, 2, 0])
		expect(burn.points).toHaveLength(8)
	})

	it('labels each boundary with the day it closes, the start with the first day', () => {
		const dates = burndownSeries([], options(day(8))).points.map(p => p.date.toISOString().slice(0, 10))
		expect(dates).toEqual([
			'2026-12-08',
			'2026-12-08',
			'2026-12-09',
			'2026-12-10',
			'2026-12-11',
			'2026-12-12',
			'2026-12-13',
			'2026-12-14',
		])
	})

	it('adds scope on the day a story is created mid-iteration, so the line steps up', () => {
		const stories = [story(4, day(1)), story(3, day(9, 16))]
		const burn = burndownSeries(stories, options(day(11)))
		expect(burn.committed).toBe(4)
		expect(burn.scope).toBe(7)
		expect(burn.points.map(p => p.remaining)).toEqual([4, 4, 4, 7, 7, 7, null, null])
		// The ideal line stays anchored on the commitment
		expect(burn.points[0].ideal).toBe(4)
	})

	it('counts stories created on the first day as committed', () => {
		const burn = burndownSeries([story(2, day(7, 0)), story(3, day(7, 23))], options(day(7, 23)))
		expect(burn.committed).toBe(5)
		expect(burn.points.slice(0, 3).map(p => p.remaining)).toEqual([5, 5, null])
	})

	it('nets out a story created and accepted on the same day', () => {
		const burn = burndownSeries([story(2, day(7)), story(3, day(9, 8), day(9, 17))], options(day(10)))
		expect(burn.points.map(p => p.remaining).slice(0, 5)).toEqual([2, 2, 2, 2, 2])
		expect(burn.scope).toBe(5)
	})

	it('uses UTC days, not the viewer timezone', () => {
		// 23:30 UTC on 9 Dec is 10 Dec in Sydney; the accept still lands at the end of 9 Dec
		const burn = burndownSeries([story(5, day(7)), story(3, day(7), new Date('2026-12-09T23:30:00Z'))], options(day(10)))
		expect(burn.points.map(p => p.remaining).slice(0, 5)).toEqual([8, 8, 5, 5, 5])
	})

	it('ignores accepts from before the iteration began', () => {
		expect(remaining([story(5, day(1), day(3))], day(8))).toEqual([0, 0, 0, null, null, null, null, null])
	})

	it('treats unestimated stories as zero points', () => {
		const burn = burndownSeries([story(null, day(7)), story(2, day(7))], options(day(8)))
		expect(burn.committed).toBe(2)
	})

	it('falls back to the scope today for the ideal line when nothing was committed on day one', () => {
		const burn = burndownSeries([story(6, day(9))], options(day(10)))
		expect(burn.committed).toBe(0)
		expect(burn.points[0].ideal).toBe(6)
		expect(burn.points.map(p => p.remaining).slice(0, 5)).toEqual([0, 0, 0, 6, 6])
	})

	it('returns a flat zero series for an empty iteration', () => {
		const burn = burndownSeries([], options(day(0, 23)))
		expect(burn.iteration).toBe(1)
		expect(burn.remaining).toBe(0)
		expect(burn.points.map(p => p.ideal).every(v => v === 0)).toBe(true)
		expect(burn.points.map(p => p.remaining)).toEqual([0, 0, null, null, null, null, null, null])
	})

	it('fills every boundary on the last day', () => {
		const burn = burndownSeries([story(4, day(7), day(13))], options(day(13, 23)))
		expect(burn.points.map(p => p.remaining)).toEqual([4, 4, 4, 4, 4, 4, 4, 0])
	})

	it('handles one-day iterations', () => {
		const burn = burndownSeries([story(3, day(4)), story(2, day(4), day(5))], { calendar: fixedCalendar(start, 1), now: day(5) })
		expect(burn.iteration).toBe(6)
		expect(burn.points.map(p => p.remaining)).toEqual([5, 3])
		expect(burn.points.map(p => p.ideal)).toEqual([5, 0])
	})
})

describe('burnupSeries', () => {
	const options = (now: Date) => ({ calendar: fixedCalendar(start, 7), now })

	it('is empty until something is accepted', () => {
		expect(burnupSeries([], options(day(20)))).toEqual([])
		expect(burnupSeries([story(5, day(1)), story(3, day(9))], options(day(20)))).toEqual([])
	})

	it('accumulates accepted points and scope per iteration, from the first accept to now', () => {
		const stories = [
			story(3, day(0), day(8)),
			story(5, day(1), day(16)),
			story(2, day(9), day(17)),
			story(8, day(10)),
			story(1, day(15)),
		]
		const series = burnupSeries(stories, options(day(22)))
		// Iteration 1 is the baseline: the scope that existed before anything was accepted
		expect(series.map(p => p.iteration)).toEqual([1, 2, 3, 4])
		expect(series.map(p => p.accepted)).toEqual([0, 3, 10, 10])
		expect(series.map(p => p.scope)).toEqual([8, 18, 19, 19])
	})

	it('draws a line from the project start when the first accept is in iteration 1', () => {
		const series = burnupSeries([story(2, day(0), day(1)), story(3, day(1))], options(day(2)))
		expect(series).toEqual([
			{ iteration: 0, accepted: 0, scope: 2 },
			{ iteration: 1, accepted: 2, scope: 5 },
		])
	})

	it('starts an imported project at the scope it was imported with, not 0 (audit B5)', () => {
		const imported = new Date(start.getTime() + 5_000)
		const pivotalCreated = new Date('2025-03-01T00:00:00Z')
		const stories = [story(4, imported, day(3)), story(2, pivotalCreated), story(8, imported), story(1, day(4))]
		const series = burnupSeries(stories, options(day(5)))
		expect(series.map(p => [p.iteration, p.accepted, p.scope])).toEqual([
			[0, 0, 14],
			[1, 4, 15],
		])
	})

	it('keeps scope at or above accepted even when a story claims a later creation date', () => {
		const series = burnupSeries([story(4, day(20), day(3))], options(day(22)))
		expect(series.map(p => [p.accepted, p.scope])).toEqual([
			[0, 0],
			[4, 4],
			[4, 4],
			[4, 4],
			[4, 4],
		])
	})

	it('includes empty iterations so the x axis stays even', () => {
		const series = burnupSeries([story(2, day(0), day(1)), story(3, day(0), day(29))], options(day(29)))
		expect(series.map(p => p.accepted)).toEqual([0, 2, 2, 2, 2, 5])
		expect(series.map(p => p.scope)).toEqual([5, 5, 5, 5, 5, 5])
	})

	it('leaves out imported accepts dated before the project began', () => {
		const imported = story(8, new Date('2026-10-01T00:00:00Z'), new Date('2026-11-01T00:00:00Z'))
		const series = burnupSeries([imported, story(2, day(0), day(8))], options(day(8)))
		expect(series.map(p => [p.iteration, p.accepted, p.scope])).toEqual([
			[1, 0, 2],
			[2, 2, 2],
		])
	})

	it('counts stories created before the project began from its first iteration', () => {
		const series = burnupSeries([story(5, new Date('2026-11-20T00:00:00Z')), story(1, day(0), day(0, 23))], options(day(0, 23)))
		expect(series.at(-1)).toEqual({ iteration: 1, accepted: 1, scope: 6 })
	})

	it('puts an accept at 23:59 UTC on the last day in that iteration', () => {
		const series = burnupSeries([story(3, day(0), new Date('2026-12-07T23:59:00Z'))], options(day(8)))
		expect(series.map(p => p.accepted)).toEqual([0, 3, 3])
		expect(series.map(p => p.iteration)).toEqual([0, 1, 2])
	})
})

describe('nextReleaseScope', () => {
	const row = (title: string, position: number, points: number | null, type = 'feature', state = 'unstarted') => ({
		title,
		type,
		state,
		position,
		points,
	})

	it('counts work in progress as ahead of a release stored above it', () => {
		const scheduled = [row('v1', 1, null, 'release'), row('Begun', 2, 3, 'feature', 'started'), row('Later', 3, 5)]
		expect(nextReleaseScope(scheduled, 0)).toEqual({ title: 'v1', points: 3 })
	})

	it('is null without a scheduled release', () => {
		expect(nextReleaseScope([row('A', 1, 3)], 10)).toBeNull()
	})

	it('adds the points above the first release, by position, to what is done', () => {
		const scheduled = [
			row('C', 30, 8),
			row('v2', 40, null, 'release'),
			row('A', 10, 2),
			row('v1', 20, null, 'release'),
			row('B', 15, null),
		]
		expect(nextReleaseScope(scheduled, 12)).toEqual({ title: 'v1', points: 14 })
	})

	it('is the accepted points when the release is at the top', () => {
		expect(nextReleaseScope([row('v1', 1, null, 'release'), row('A', 2, 5)], 7)).toEqual({ title: 'v1', points: 7 })
	})
})
