import { iterationNumberAt, iterationStartDate, unclampedIterationAt, type IterationCalendar } from './iterations'
import { LIST_WINDOW } from './list-window'

// Past this the server would near D1's limit on queries per request; search still finds older stories
export const DONE_LIMIT_MAX = 10_000

/** The number in ?show=, a multiple of LIST_WINDOW. */
export function parseDoneLimit(value: string | null): number {
	const asked = value !== null && /^\d+$/.test(value) ? Number(value) : 0
	return Math.min(DONE_LIMIT_MAX, Math.max(LIST_WINDOW, Math.ceil(asked / LIST_WINDOW) * LIST_WINDOW))
}

interface DoneWindow {
	/** The oldest iteration sent; null when everything is */
	from: number | null
	/** Where it starts */
	since: Date | undefined
	/** Set when that iteration is too big to send whole: only this many of the newest stories are sent */
	newest: number | undefined
	/** Accepted stories left out */
	hidden: number
}

/**
 * The newest iterations holding at least `limit` stories, whole. One that would run a full LIST_WINDOW past the limit is cut
 * at it, so each larger limit always shows more. The current iteration is never cut: the board counts its points from its stories.
 */
export function doneWindow(
	accepted: ReadonlyArray<{ acceptedAt: Date }>,
	{ calendar, now, limit }: { calendar: IterationCalendar; now: Date; limit: number },
): DoneWindow {
	const everything = { from: null, since: undefined, newest: undefined, hidden: 0 }
	if (accepted.length <= limit) return everything
	const sizes = new Map<number, number>()
	for (const { acceptedAt } of accepted) {
		const n = unclampedIterationAt(calendar, acceptedAt)
		sizes.set(n, (sizes.get(n) ?? 0) + 1)
	}
	const current = iterationNumberAt(calendar, now)
	let from = current
	let shown = 0
	let newest: number | undefined
	for (const [n, size] of [...sizes].sort(([a], [b]) => b - a)) {
		if (n < current) {
			if (shown >= limit) break
			from = n
			if (shown + size >= limit + LIST_WINDOW) {
				shown = newest = limit
				break
			}
		}
		shown += size
	}
	const hidden = accepted.length - shown
	return hidden === 0 ? everything : { from, since: iterationStartDate(calendar, from), newest, hidden }
}

/** What these iterations are worth in all, for those with stories left out. */
export function pointsOfIterations(
	accepted: ReadonlyArray<{ points: number | null; acceptedAt: Date }>,
	calendar: IterationCalendar,
	iterations: readonly number[],
): Record<number, number> {
	const points = Object.fromEntries(iterations.map(n => [n, 0]))
	for (const story of accepted) {
		const n = unclampedIterationAt(calendar, story.acceptedAt)
		if (n in points) points[n] += story.points ?? 0
	}
	return points
}
