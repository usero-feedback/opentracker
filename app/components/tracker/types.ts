import type { Story, StoryType, StoryState, Label, Comment } from '~/utils/tracker-db.server'

export type { Story, StoryType, StoryState, Label, Comment }

export interface VelocityDataPoint {
	iteration: number
	points: number
	startDate: Date
	endDate: Date
}

export interface TrackerLoaderData {
	currentStories: Story[]
	iceboxStories: Story[]
	/** Accepted in the current iteration */
	acceptedStories: Story[]
	/** Every accepted story, loaded only with ?view=done */
	doneStories: Story[] | null
	labels: Label[]
	stats: {
		currentCount: number
		currentPoints: number
		iceboxCount: number
		doneCount: number
	}
	project: {
		name: string
		/** Manual velocity if set, else the 3-iteration average */
		velocity: number
		velocityOverride: number | null
		computedVelocity: number
		iterationLength: number
		startDate: Date
		isPublic: boolean
		/** The board's absolute URL, shared when the board is public */
		url: string
	}
	velocityData: VelocityDataPoint[]
	initialExpandedStory: number | null
	/** Anyone but the owner, on a public board */
	readOnly: boolean
	signedIn: boolean
}
