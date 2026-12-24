// Iteration calendar shared by server and browser: whole UTC days from the project's start, numbered from 1.

const DAY_MS = 24 * 60 * 60 * 1000

function startOfUtcDay(date: Date): number {
	return Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate())
}

/** Iterations from `from` on start on `start` and run `length` days each, until the next segment. */
export interface IterationSegment {
	from: number
	start: Date
	length: number
}

/**
 * Ascending by `from`, never empty, each segment starting where the one before leads. Iteration 1 starts on the project's first
 * day; a first segment from 0 dates the accepts from before it.
 */
export type IterationCalendar = readonly IterationSegment[]

export function fixedCalendar(projectStart: Date, lengthDays: number): IterationCalendar {
	return [{ from: 1, start: new Date(startOfUtcDay(new Date(projectStart))), length: lengthDays }]
}

export function calendarStart(calendar: IterationCalendar): Date {
	return iterationStartDate(calendar, 1)
}

/** The length future iterations get. */
export function currentLength(calendar: IterationCalendar): number {
	return calendar[calendar.length - 1].length
}

function segmentForIteration(calendar: IterationCalendar, iteration: number): IterationSegment {
	let found = calendar[0]
	for (const segment of calendar) if (segment.from <= iteration) found = segment
	return found
}

function segmentForDay(calendar: IterationCalendar, day: number): IterationSegment {
	let found = calendar[0]
	for (const segment of calendar) if (startOfUtcDay(new Date(segment.start)) <= day) found = segment
	return found
}

export function iterationStartDate(calendar: IterationCalendar, iteration: number): Date {
	const segment = segmentForIteration(calendar, iteration)
	return new Date(startOfUtcDay(new Date(segment.start)) + (iteration - segment.from) * segment.length * DAY_MS)
}

/** The last day of the iteration (UTC midnight of that day). */
export function iterationEndDate(calendar: IterationCalendar, iteration: number): Date {
	return new Date(iterationStartDate(calendar, iteration + 1).getTime() - DAY_MS)
}

export function iterationLengthDays(calendar: IterationCalendar, iteration: number): number {
	return Math.round(
		(iterationStartDate(calendar, iteration + 1).getTime() - iterationStartDate(calendar, iteration).getTime()) / DAY_MS,
	)
}

/** The iteration a moment falls in, zero or negative before the project started (imported history keeps its own weeks). */
export function unclampedIterationAt(calendar: IterationCalendar, at: Date): number {
	const day = startOfUtcDay(new Date(at))
	const segment = segmentForDay(calendar, day)
	const elapsedDays = Math.floor((day - startOfUtcDay(new Date(segment.start))) / DAY_MS)
	return segment.from + Math.floor(elapsedDays / segment.length)
}

/** The iteration a moment falls in; anything before the project started counts as iteration 1. */
export function iterationNumberAt(calendar: IterationCalendar, at: Date): number {
	return Math.max(1, unclampedIterationAt(calendar, at))
}

/**
 * A new length or start weekday (0 Sunday, UTC) from today on: earlier iterations keep their dates, the current one keeps
 * its start and runs to the first chosen weekday at least the new length away (never before tomorrow).
 */
export function replanCalendar(calendar: IterationCalendar, now: Date, lengthDays: number, weekday: number): IterationCalendar {
	const current = iterationNumberAt(calendar, now)
	const currentStart = iterationStartDate(calendar, current).getTime()
	const earliest = Math.max(currentStart + lengthDays * DAY_MS, startOfUtcDay(now) + DAY_MS)
	const next = earliest + ((weekday - new Date(earliest).getUTCDay() + 7) % 7) * DAY_MS
	const firstLength = Math.round((next - currentStart) / DAY_MS)
	const added: IterationSegment[] =
		firstLength === lengthDays
			? [{ from: current, start: new Date(currentStart), length: lengthDays }]
			: [
					{ from: current, start: new Date(currentStart), length: firstLength },
					{ from: current + 1, start: new Date(next), length: lengthDays },
				]
	const planned = mergeSegments([...calendar.filter(segment => segment.from < current), ...added])
	const [first] = planned
	const { length } = calendar[0]
	// Back to one length from day one
	if (first.from === 0 && planned.length === 1) return fixedCalendar(calendarStart(calendar), first.length)
	// A change in iteration 1: accepts from before the project, such as an import's, keep the weeks they had
	if (first.from === 1 && first.length !== length)
		return [{ from: 0, start: new Date(currentStart - length * DAY_MS), length }, ...planned]
	return planned
}

// Drops a segment that only continues the one before it
function mergeSegments(segments: IterationSegment[]): IterationSegment[] {
	const merged: IterationSegment[] = []
	for (const segment of segments) {
		const previous = merged.at(-1)
		const continues =
			previous !== undefined &&
			previous.length === segment.length &&
			startOfUtcDay(new Date(previous.start)) + (segment.from - previous.from) * previous.length * DAY_MS ===
				startOfUtcDay(new Date(segment.start))
		if (!continues) merged.push(segment)
	}
	return merged
}

/** The UTC weekday future iterations start on. */
export function startWeekday(calendar: IterationCalendar, now: Date): number {
	return iterationStartDate(calendar, iterationNumberAt(calendar, now) + 1).getUTCDay()
}

/** The most iterations a velocity report covers: ten years of weeks. */
export const MAX_REPORTED_ITERATIONS = 520

/** Iteration numbers from `first` to `current`, the newest MAX_REPORTED_ITERATIONS of them. */
export function reportedIterations(first: number, current: number): number[] {
	const from = Math.max(first, current - MAX_REPORTED_ITERATIONS + 1)
	return Array.from({ length: Math.max(0, current - from + 1) }, (_, i) => from + i)
}

/** The velocity report's bars: one per iteration from the first accept to the current one, empty iterations included. */
export function velocityBars(
	accepted: ReadonlyArray<{ points: number | null; acceptedAt: Date }>,
	calendar: IterationCalendar,
	now: Date,
): Array<{ iteration: number; points: number }> {
	if (accepted.length === 0) return []
	const current = iterationNumberAt(calendar, now)
	const byIteration = acceptedPointsByIteration(accepted, calendar)
	return reportedIterations(Math.min(current, ...byIteration.keys()), current).map(iteration => ({
		iteration,
		points: byIteration.get(iteration) ?? 0,
	}))
}

export const DEFAULT_VELOCITY_WINDOW = 3

// Mean points accepted over the last `window` completed iterations; the initial velocity before any, or when those had no accepts.
export function computeVelocity(
	accepted: ReadonlyArray<{ points: number | null; acceptedAt: Date }>,
	options: { calendar: IterationCalendar; now: Date; initialVelocity: number; window?: number },
): number {
	const { calendar, now, initialVelocity } = options
	const window = options.window ?? DEFAULT_VELOCITY_WINDOW
	const current = iterationNumberAt(calendar, now)
	const byIteration = acceptedPointsByIteration(accepted, calendar)
	const first = Math.min(...byIteration.keys())
	const lastCompleted = current - 1
	if (!Number.isFinite(first) || first > lastCompleted) return initialVelocity
	const from = Math.max(first, lastCompleted - window + 1)
	let total = 0
	let anyAccepts = false
	for (let i = from; i <= lastCompleted; i++) {
		const points = byIteration.get(i)
		if (points !== undefined) anyAccepts = true
		total += points ?? 0
	}
	if (!anyAccepts) return initialVelocity
	return Math.max(1, Math.round(total / (lastCompleted - from + 1)))
}

// Accepts dated before the project started are imported history and never count toward its own iterations
export function isOwnAccept(acceptedAt: Date, calendar: IterationCalendar): boolean {
	return startOfUtcDay(new Date(acceptedAt)) >= startOfUtcDay(calendarStart(calendar))
}

export function acceptedPointsByIteration(
	accepted: ReadonlyArray<{ points: number | null; acceptedAt: Date }>,
	calendar: IterationCalendar,
): Map<number, number> {
	const byIteration = new Map<number, number>()
	for (const story of accepted) {
		if (!isOwnAccept(story.acceptedAt, calendar)) continue
		const iteration = iterationNumberAt(calendar, new Date(story.acceptedAt))
		byIteration.set(iteration, (byIteration.get(iteration) ?? 0) + (story.points ?? 0))
	}
	return byIteration
}
