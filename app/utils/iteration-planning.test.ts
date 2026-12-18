import { describe, expect, it } from 'vitest'
import {
	daysLate,
	epicProjections,
	formatProjectedDate,
	groupStoriesIntoIterations,
	projectedDates,
	type PlannedStory,
} from './iteration-planning'
import { fixedCalendar, replanCalendar, type IterationCalendar } from './iterations'

interface TestStory extends PlannedStory {
	labels: { id: string }[]
}

// A Monday
const start = new Date('2027-01-04T09:00:00Z')
let n = 0
const story = (
	id: string,
	points: number | null,
	labels: string[] = [],
	state: PlannedStory['state'] = 'unstarted',
): TestStory => ({
	id,
	number: ++n,
	position: n,
	state,
	points,
	labels: labels.map(label => ({ id: label })),
})
const iso = (date: Date | null | undefined) => date?.toISOString().slice(0, 10) ?? null

function landing(stories: TestStory[], velocity: number, calendar: IterationCalendar, now = start, acceptedPoints = 0) {
	const dates = projectedDates(groupStoriesIntoIterations(stories, { velocity, calendar, now, acceptedPoints }))
	return Object.fromEntries([...dates].map(([id, date]) => [id, iso(date)]))
}

describe('projectedDates', () => {
	it('gives a release the last day of the iteration it lands in, for every iteration length', () => {
		const stories = [story('a', 4), story('b', 4), story('release', null), story('c', 4), story('later', null)]
		const dates = (length: number) => landing(stories, 8, fixedCalendar(start, length))
		expect(dates(7)).toMatchObject({ release: '2027-01-10', later: '2027-01-17' })
		expect(dates(14)).toMatchObject({ release: '2027-01-17', later: '2027-01-31' })
		expect(dates(28)).toMatchObject({ release: '2027-01-31', later: '2027-02-28' })
	})

	it('follows a new start day from the next iteration on', () => {
		const stories = [story('a', 8), story('now', null), story('b', 8), story('next', null)]
		// From Thursday: this week runs on to the Wednesday after, then whole weeks
		const calendar = replanCalendar(fixedCalendar(start, 7), new Date('2027-01-05T12:00:00Z'), 7, 4)
		expect(landing(stories, 8, calendar)).toMatchObject({ now: '2027-01-13', next: '2027-01-20' })
	})

	it('moves with velocity, the order of the stories and what is already accepted', () => {
		const calendar = fixedCalendar(start, 7)
		const [a, b, release] = [story('a', 4), story('b', 4), story('release', null)]
		expect(landing([a, b, release], 8, calendar).release).toBe('2027-01-10')
		expect(landing([a, b, release], 4, calendar).release).toBe('2027-01-17')
		expect(landing([a, b, { ...release, position: a.position - 1 }], 4, calendar).release).toBe('2027-01-10')
		expect(landing([a, b, release], 8, calendar, start, 4).release).toBe('2027-01-17')
	})

	it('gives a story bigger than the velocity an iteration of its own', () => {
		const stories = [story('a', 8), story('b', 8), story('c', 1)]
		expect(landing(stories, 5, fixedCalendar(start, 7))).toEqual({ a: '2027-01-10', b: '2027-01-17', c: '2027-01-24' })
	})

	it('keeps a release with the work above it when that goes past the velocity', () => {
		const calendar = fixedCalendar(start, 7)
		// Everything above it accepted, 12 points at a velocity of 10
		expect(landing([story('release', null)], 10, calendar, start, 12)).toEqual({ release: '2027-01-10' })
		// Work in progress bigger than the velocity, then one story bigger than it
		const started = story('started', 12, [], 'started')
		expect(landing([started, story('release', null), story('next', 1)], 10, calendar)).toEqual({
			started: '2027-01-10',
			release: '2027-01-10',
			next: '2027-01-17',
		})
		expect(landing([story('big', 8), story('release', 0), story('next', 1)], 5, calendar)).toEqual({
			big: '2027-01-10',
			release: '2027-01-10',
			next: '2027-01-17',
		})
	})

	it('counts from the iteration running now, and keeps work in progress in it', () => {
		const stories = [story('started', 8, [], 'started'), story('a', 8)]
		const dates = landing(stories, 8, fixedCalendar(start, 7), new Date('2027-01-20T23:30:00Z'))
		expect(dates).toEqual({ started: '2027-01-24', a: '2027-01-31' })
	})
})

describe('daysLate', () => {
	it('is 0 up to and on the deadline, then whole days', () => {
		const projected = new Date('2027-01-24T00:00:00Z')
		expect(daysLate(projected, '2027-01-25')).toBe(0)
		expect(daysLate(projected, '2027-01-24')).toBe(0)
		expect(daysLate(projected, '2027-01-23')).toBe(1)
		expect(daysLate(projected, '2026-12-24')).toBe(31)
	})
})

describe('epicProjections', () => {
	const project = (current: TestStory[], icebox: TestStory[]) =>
		epicProjections(groupStoriesIntoIterations(current, { velocity: 4, calendar: fixedCalendar(start, 7), now: start }), icebox)

	it("dates an epic by its last planned story and counts the icebox's apart", () => {
		const projections = project(
			[story('a', 4, ['billing', 'search']), story('b', 4, ['billing']), story('c', 4)],
			[story('d', 2, ['billing'], 'unscheduled'), story('e', null, ['billing', 'ideas'], 'unscheduled')],
		)
		expect(iso(projections.get('billing')?.date)).toBe('2027-01-17')
		expect(projections.get('billing')?.icebox).toBe(2)
		expect(iso(projections.get('search')?.date)).toBe('2027-01-10')
		expect(projections.get('search')?.icebox).toBe(0)
		expect(projections.get('ideas')).toEqual({ date: null, icebox: 1 })
	})

	it('has nothing for an epic with no stories left to accept', () => {
		expect(project([story('a', 4)], []).get('billing')).toBeUndefined()
	})
})

describe('formatProjectedDate', () => {
	it('adds the year only when the date is about a year away or more', () => {
		expect(formatProjectedDate(new Date('2027-01-24T00:00:00Z'), new Date('2026-12-18T12:00:00Z'))).toBe('24 Jan')
		expect(formatProjectedDate(new Date('2028-01-24T00:00:00Z'), new Date('2026-12-18T12:00:00Z'))).toBe('24 Jan 2028')
	})
})
