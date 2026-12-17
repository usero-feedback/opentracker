// Iteration calendar shared by server and browser: whole UTC days from the project's creation date, numbered from 1.

const DAY_MS = 24 * 60 * 60 * 1000

function startOfUtcDay(date: Date): number {
	return Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate())
}

export function iterationStartDate(projectStart: Date, lengthDays: number, iteration: number): Date {
	return new Date(startOfUtcDay(new Date(projectStart)) + (iteration - 1) * lengthDays * DAY_MS)
}

/** The last day of the iteration (UTC midnight of that day). */
export function iterationEndDate(projectStart: Date, lengthDays: number, iteration: number): Date {
	return new Date(iterationStartDate(projectStart, lengthDays, iteration).getTime() + (lengthDays - 1) * DAY_MS)
}

/** The iteration a moment falls in, zero or negative before the project started (imported history keeps its own weeks). */
export function unclampedIterationAt(projectStart: Date, lengthDays: number, at: Date): number {
	const elapsedDays = Math.floor((startOfUtcDay(at) - startOfUtcDay(new Date(projectStart))) / DAY_MS)
	return Math.floor(elapsedDays / lengthDays) + 1
}

/** The iteration a moment falls in; anything before the project started counts as iteration 1. */
export function iterationNumberAt(projectStart: Date, lengthDays: number, at: Date): number {
	return Math.max(1, unclampedIterationAt(projectStart, lengthDays, at))
}

export const VELOCITY_WINDOW = 3

// Mean points accepted over the last 3 completed iterations; the initial velocity before any, or when those had no accepts.
export function computeVelocity(
	accepted: ReadonlyArray<{ points: number | null; acceptedAt: Date }>,
	options: { projectStart: Date; lengthDays: number; now: Date; initialVelocity: number },
): number {
	const { projectStart, lengthDays, now, initialVelocity } = options
	const current = iterationNumberAt(projectStart, lengthDays, now)
	const byIteration = acceptedPointsByIteration(accepted, projectStart, lengthDays)
	const first = Math.min(...byIteration.keys())
	const lastCompleted = current - 1
	if (!Number.isFinite(first) || first > lastCompleted) return initialVelocity
	const from = Math.max(first, lastCompleted - VELOCITY_WINDOW + 1)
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
export function isOwnAccept(acceptedAt: Date, projectStart: Date): boolean {
	return new Date(acceptedAt).getTime() >= new Date(projectStart).getTime()
}

export function acceptedPointsByIteration(
	accepted: ReadonlyArray<{ points: number | null; acceptedAt: Date }>,
	projectStart: Date,
	lengthDays: number,
): Map<number, number> {
	const byIteration = new Map<number, number>()
	for (const story of accepted) {
		if (!isOwnAccept(story.acceptedAt, projectStart)) continue
		const iteration = iterationNumberAt(projectStart, lengthDays, new Date(story.acceptedAt))
		byIteration.set(iteration, (byIteration.get(iteration) ?? 0) + (story.points ?? 0))
	}
	return byIteration
}
