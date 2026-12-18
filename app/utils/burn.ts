// Burndown and burnup series on the iteration calendar: whole UTC days, as in ./iterations.
import {
	calendarStart,
	isOwnAccept,
	iterationLengthDays,
	iterationNumberAt,
	iterationStartDate,
	type IterationCalendar,
} from './iterations'
import { isWorkInProgress } from './story-position'

const DAY_MS = 24 * 60 * 60 * 1000

function startOfUtcDay(date: Date): number {
	return Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate())
}

function utcDayIndex(at: Date, start: Date): number {
	return Math.floor((startOfUtcDay(new Date(at)) - startOfUtcDay(new Date(start))) / DAY_MS)
}

export interface BurnStory {
	points: number | null
	createdAt: Date
	/** Null while the story is not accepted */
	acceptedAt: Date | null
}

export interface BurndownPoint {
	/** Day boundary: 0 is the iteration's start, n is the end of its nth day */
	day: number
	/** The UTC day this boundary closes; day 0 shows the first day */
	date: Date
	/** Null after now */
	remaining: number | null
	ideal: number
}

export interface Burndown {
	iteration: number
	startDate: Date
	lengthDays: number
	/** Points in scope on the first day */
	committed: number
	/** Points in scope now, including anything added since */
	scope: number
	remaining: number
	points: BurndownPoint[]
}

// Stories in the current iteration, accepted or not. A story counts from the day it was created (the first day if
// earlier), so scope added mid-iteration shows as a step up; stories moved in from the icebox count from day one.
export function burndownSeries(stories: ReadonlyArray<BurnStory>, options: { calendar: IterationCalendar; now: Date }): Burndown {
	const { calendar, now } = options
	const iteration = iterationNumberAt(calendar, now)
	const startDate = iterationStartDate(calendar, iteration)
	const lengthDays = iterationLengthDays(calendar, iteration)
	const today = Math.min(lengthDays - 1, Math.max(0, utcDayIndex(now, startDate)))

	const tracked = stories.flatMap(story => {
		const acceptedDay = story.acceptedAt === null ? null : utcDayIndex(story.acceptedAt, startDate)
		// Accepted before this iteration began belongs to an earlier one
		if (acceptedDay !== null && acceptedDay < 0) return []
		const createdDay = Math.max(0, utcDayIndex(story.createdAt, startDate))
		return [{ points: story.points ?? 0, scopeDay: Math.min(createdDay, acceptedDay ?? createdDay), acceptedDay }]
	})

	// State at a boundary: day 0 counts the first day's additions, day n everything through the end of day n
	const scopeAt = (day: number) => tracked.reduce((sum, s) => (s.scopeDay <= Math.max(0, day - 1) ? sum + s.points : sum), 0)
	const remainingAt = (day: number) =>
		tracked.reduce(
			(sum, s) =>
				s.scopeDay <= Math.max(0, day - 1) && (s.acceptedDay === null || s.acceptedDay > day - 1) ? sum + s.points : sum,
			0,
		)

	const committed = scopeAt(0)
	const scope = scopeAt(today + 1)
	const idealStart = committed > 0 ? committed : scope
	const points = Array.from({ length: lengthDays + 1 }, (_, day): BurndownPoint => {
		const date = new Date(startDate.getTime() + Math.max(0, day - 1) * DAY_MS)
		const remaining = day <= today + 1 ? remainingAt(day) : null
		return { day, date, remaining, ideal: Math.round(idealStart * (1 - day / lengthDays) * 10) / 10 }
	})

	return { iteration, startDate, lengthDays, committed, scope, remaining: remainingAt(today + 1), points }
}

export interface BurnupPoint {
	/** The first point is the iteration before the first accept, which may be 0, the project's start */
	iteration: number
	/** Points accepted by the end of this iteration, cumulative */
	accepted: number
	/** Points of every accepted or scheduled story that existed by the end of this iteration */
	scope: number
}

// One point per iteration end from just before the first accept to now. Pass accepted stories plus estimated stories outside the
// icebox; imported accepts dated before the project began are left out, as velocity leaves them out.
export function burnupSeries(
	stories: ReadonlyArray<BurnStory>,
	options: { calendar: IterationCalendar; now: Date },
): BurnupPoint[] {
	const { calendar, now } = options
	const projectStart = calendarStart(calendar)
	const iterationAt = (at: Date) => iterationNumberAt(calendar, new Date(at))

	const tracked = stories.flatMap(story => {
		if (story.acceptedAt !== null && !isOwnAccept(story.acceptedAt, calendar)) return []
		// Stories from the project's first day, such as an import, are the scope it started with
		const created = utcDayIndex(story.createdAt, projectStart) <= 0 ? 0 : iterationAt(story.createdAt)
		const accepted = story.acceptedAt === null ? null : iterationAt(story.acceptedAt)
		return [{ points: story.points ?? 0, scopeIteration: Math.min(created, accepted ?? created), accepted }]
	})

	const acceptIterations = tracked.flatMap(s => (s.accepted === null ? [] : [s.accepted]))
	if (acceptIterations.length === 0) return []
	const current = iterationAt(now)
	const first = Math.min(current, ...acceptIterations)

	// Starts from the baseline at the end of the iteration before the first accept, so even one iteration draws a line
	return Array.from({ length: current - first + 2 }, (_, i) => {
		const iteration = first - 1 + i
		let accepted = 0
		let scope = 0
		for (const s of tracked) {
			if (s.scopeIteration <= iteration) scope += s.points
			if (s.accepted !== null && s.accepted <= iteration) accepted += s.points
		}
		return { iteration, accepted, scope }
	})
}

export interface ReleaseScope {
	title: string
	/** Accepted points plus everything scheduled above the release */
	points: number
}

// The first release still to ship; its scope is what is done plus every story above it in Current and Backlog.
export function nextReleaseScope(
	scheduled: ReadonlyArray<{ title: string; type: string; state: string; position: number; points: number | null }>,
	acceptedPoints: number,
): ReleaseScope | null {
	// Board order: work in progress first, then position
	const ordered = [...scheduled].sort(
		(a, b) => Number(!isWorkInProgress(a.state)) - Number(!isWorkInProgress(b.state)) || a.position - b.position,
	)
	const index = ordered.findIndex(story => story.type === 'release')
	if (index === -1) return null
	const ahead = ordered.slice(0, index).reduce((sum, story) => sum + (story.points ?? 0), 0)
	return { title: ordered[index].title, points: acceptedPoints + ahead }
}
