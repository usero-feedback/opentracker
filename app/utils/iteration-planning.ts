import type { Story } from './tracker-db.server'
import { iterationEndDate, iterationNumberAt, iterationStartDate } from './iterations'

export type ReleaseRisk = 'on-track' | 'at-risk' | 'overdue'

export interface IterationGroup {
	index: number
	startDate: Date
	endDate: Date
	isCurrent: boolean
	stories: Story[]
	totalPoints: number
	acceptedPoints: number
}

interface IterationPlanningOptions {
	velocity: number
	iterationLengthDays: number
	projectStartDate: Date
	/** Points already accepted in the current iteration; they use up its capacity. */
	acceptedPoints?: number
	now?: Date
}

/**
 * Groups the Current column (in position order) into iterations: the current one is filled to velocity, counting points already
 * accepted in it, and the rest spill into the backlog. Work in progress never spills out of the current iteration.
 */
export function groupStoriesIntoIterations(stories: Story[], options: IterationPlanningOptions): IterationGroup[] {
	const { velocity, iterationLengthDays, projectStartDate } = options
	const acceptedPoints = options.acceptedPoints ?? 0
	const currentNumber = iterationNumberAt(projectStartDate, iterationLengthDays, options.now ?? new Date())

	const iterations: IterationGroup[] = []
	let number = currentNumber
	let points = acceptedPoints
	let group: Story[] = []

	const close = () => {
		const isCurrent = number === currentNumber
		iterations.push({
			index: number,
			startDate: iterationStartDate(projectStartDate, iterationLengthDays, number),
			endDate: iterationEndDate(projectStartDate, iterationLengthDays, number),
			isCurrent,
			stories: group,
			totalPoints: points,
			acceptedPoints: isCurrent ? acceptedPoints : 0,
		})
		number++
		points = 0
		group = []
	}

	const sortedStories = [...stories].sort((a, b) => a.position - b.position)
	for (const story of sortedStories) {
		const storyPoints = story.points ?? 0 // Unestimated = 0 for planning
		const inProgress = number === currentNumber && story.state !== 'unstarted'
		if (!inProgress && (group.length > 0 || points > 0) && points + storyPoints > velocity) close()
		points += storyPoints
		group.push(story)
	}

	if (group.length > 0 || (iterations.length === 0 && acceptedPoints > 0)) close()
	return iterations
}

/**
 * Calculate the risk level for a release story based on velocity planning.
 *
 * @param release - The release story with a deadline
 * @param releaseIterationEndDate - The end date of the iteration containing this release
 * @param iterationLengthDays - Length of one iteration in days
 * @returns Risk level: 'on-track', 'at-risk', or 'overdue'
 */
export function calculateReleaseRisk(release: Story, releaseIterationEndDate: Date, iterationLengthDays: number): ReleaseRisk {
	if (!release.deadline) return 'on-track' // No deadline = always fine

	// Parse as local timezone by appending time
	const deadline = new Date(release.deadline + 'T00:00:00')
	deadline.setHours(23, 59, 59, 999) // End of deadline day
	const today = new Date()
	today.setHours(0, 0, 0, 0)

	// Already past deadline
	if (deadline < today) return 'overdue'

	// Normalize releaseIterationEndDate
	const iterationEnd = new Date(releaseIterationEndDate)
	iterationEnd.setHours(23, 59, 59, 999)

	// Won't finish in time based on velocity - at risk, not overdue yet
	if (iterationEnd > deadline) return 'at-risk'

	// Check if it's close (within 1 iteration of deadline)
	const bufferDate = addDays(deadline, -iterationLengthDays)
	if (iterationEnd > bufferDate) return 'at-risk'

	return 'on-track'
}

/**
 * Find which iteration a release story falls into based on the iteration groups.
 */
export function findReleaseIteration(releaseStory: Story, iterations: IterationGroup[]): IterationGroup | undefined {
	for (const iteration of iterations) {
		if (iteration.stories.some(s => s.id === releaseStory.id)) {
			return iteration
		}
	}
	return undefined
}

// Helper function to add days to a date
function addDays(date: Date, days: number): Date {
	const result = new Date(date)
	result.setDate(result.getDate() + days)
	return result
}

/**
 * Format a date for iteration header display.
 * Shows "2 Dec" format.
 */
export function formatIterationDate(date: Date): string {
	return date.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' })
}
