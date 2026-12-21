import type { Story, StoryState } from './tracker-db.server'
import {
	acceptedPointsByIteration,
	isOwnAccept,
	iterationEndDate,
	iterationNumberAt,
	iterationStartDate,
	type IterationCalendar,
} from './iterations'
import { compareCurrentOrder, type Ordered } from './story-position'

const DAY_MS = 24 * 60 * 60 * 1000

/** What planning needs of a story. */
export interface PlannedStory extends Ordered {
	state: StoryState
	points: number | null
}

export interface IterationGroup<T extends PlannedStory = Story> {
	index: number
	startDate: Date
	endDate: Date
	isCurrent: boolean
	stories: T[]
	totalPoints: number
	acceptedPoints: number
}

export interface IterationPlanningOptions {
	velocity: number
	calendar: IterationCalendar
	/** Points already accepted in the current iteration; they use up its capacity. */
	acceptedPoints?: number
	now?: Date
}

// Work in progress always belongs to the current iteration, as in Pivotal; unstarted stories fill what velocity leaves, in order.
export function groupStoriesIntoIterations<T extends PlannedStory>(
	stories: readonly T[],
	options: IterationPlanningOptions,
): IterationGroup<T>[] {
	const { velocity, calendar } = options
	const acceptedPoints = options.acceptedPoints ?? 0
	const currentNumber = iterationNumberAt(calendar, options.now ?? new Date())

	const sortedStories = [...stories].sort(compareCurrentOrder)
	const inProgress = sortedStories.filter(s => s.state !== 'unstarted')
	const unstarted = sortedStories.filter(s => s.state === 'unstarted')

	const iterations: IterationGroup<T>[] = []
	let number = currentNumber
	let points = acceptedPoints + inProgress.reduce((sum, s) => sum + (s.points ?? 0), 0)
	let group: T[] = [...inProgress]

	const close = () => {
		const isCurrent = number === currentNumber
		iterations.push({
			index: number,
			startDate: iterationStartDate(calendar, number),
			endDate: iterationEndDate(calendar, number),
			isCurrent,
			// Already board order: work in progress, then unstarted, each by position
			stories: group,
			totalPoints: points,
			acceptedPoints: isCurrent ? acceptedPoints : 0,
		})
		number++
		points = 0
		group = []
	}

	for (const story of unstarted) {
		const storyPoints = story.points ?? 0 // Unestimated = 0 for planning
		// A story with no points takes no room, so it stays with the work above it
		if (storyPoints > 0 && (group.length > 0 || points > 0) && points + storyPoints > velocity) close()
		points += storyPoints
		group.push(story)
	}

	if (group.length > 0 || (iterations.length === 0 && acceptedPoints > 0)) close()
	return iterations
}

/** The stories accepted in the current iteration, newest first; one with no accept date counts from its last change, as in Done. */
export function acceptedThisIteration<T extends { state: StoryState; acceptedAt: Date | null; updatedAt: Date }>(
	stories: readonly T[],
	calendar: IterationCalendar,
	now = new Date(),
): Array<T & { acceptedAt: Date }> {
	const current = iterationNumberAt(calendar, now)
	return stories
		.filter(s => s.state === 'accepted')
		.map(s => ({ ...s, acceptedAt: new Date(s.acceptedAt ?? s.updatedAt) }))
		.filter(s => isOwnAccept(s.acceptedAt, calendar) && iterationNumberAt(calendar, s.acceptedAt) === current)
		.sort((a, b) => b.acceptedAt.getTime() - a.acceptedAt.getTime())
}

/** The plan as the board shows it, given its accepted stories. */
export function planIterations<T extends PlannedStory>(
	stories: readonly T[],
	accepted: ReadonlyArray<{ points: number | null; acceptedAt: Date }>,
	{ velocity, calendar, now = new Date() }: Omit<IterationPlanningOptions, 'acceptedPoints'>,
): IterationGroup<T>[] {
	const acceptedPoints = acceptedPointsByIteration(accepted, calendar).get(iterationNumberAt(calendar, now)) ?? 0
	return groupStoriesIntoIterations(stories, { velocity, calendar, now, acceptedPoints })
}

/** When each planned story should be done, by id: the last day of the iteration it lands in. */
export function projectedDates<T extends PlannedStory>(iterations: ReadonlyArray<IterationGroup<T>>): Map<string, Date> {
	return new Map(iterations.flatMap(({ stories, endDate }) => stories.map((s): [string, Date] => [s.id, endDate])))
}

export interface EpicProjection {
	/** When its last planned story should be done; null with none planned */
	date: Date | null
	/** Stories in the icebox, which have no date */
	icebox: number
}

interface Labelled {
	labels: ReadonlyArray<{ id: string }>
}

/** Projections by label id; a label with no stories left to accept has none. */
export function epicProjections<T extends PlannedStory & Labelled>(
	iterations: ReadonlyArray<IterationGroup<T>>,
	icebox: ReadonlyArray<Labelled>,
): Map<string, EpicProjection> {
	const projections = new Map<string, EpicProjection>()
	for (const { stories, endDate } of iterations) {
		// Iterations run in date order, so the last one wins
		for (const { labels } of stories) for (const { id } of labels) projections.set(id, { date: endDate, icebox: 0 })
	}
	for (const { labels } of icebox) {
		for (const { id } of labels) {
			const { date, icebox: count } = projections.get(id) ?? { date: null, icebox: 0 }
			projections.set(id, { date, icebox: count + 1 })
		}
	}
	return projections
}

/** Whole days a projected date falls after a deadline (YYYY-MM-DD); 0 when on time. */
export function daysLate(projected: Date, deadline: string): number {
	return Math.max(0, Math.round((projected.getTime() - new Date(deadline).getTime()) / DAY_MS))
}

/**
 * Format a date for iteration header display.
 * Shows "2 Dec" format.
 */
export function formatIterationDate(date: Date): string {
	return date.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' })
}

/** "24 Jan", with the year once the same day and month could mean an earlier one. */
export function formatProjectedDate(date: Date, now = new Date()): string {
	const year = date.getTime() - now.getTime() > 330 * DAY_MS ? 'numeric' : undefined
	return date.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year, timeZone: 'UTC' })
}
