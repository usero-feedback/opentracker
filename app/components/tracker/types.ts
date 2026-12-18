import type { Story, StoryType, StoryState, Label, Comment } from '~/utils/tracker-db.server'
import type { BoardAccess } from '~/utils/board-access'
import type { EpicSummary } from '~/utils/epics'
import type { BoardPerson, StoryOwner } from '~/utils/owners'
import type { IterationCalendar } from '~/utils/iterations'

export type { Story, StoryType, StoryState, Label, Comment, BoardPerson, StoryOwner }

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
	/** In priority order */
	epics: EpicSummary[]
	/** The accepted stories of the epic named in ?epic= */
	epicAccepted: { epicId: string; stories: Story[] } | null
	stats: {
		currentCount: number
		currentPoints: number
		iceboxCount: number
		doneCount: number
	}
	project: {
		name: string
		/** Manual velocity if set, else the average over velocityWindow iterations */
		velocity: number
		velocityOverride: number | null
		computedVelocity: number
		velocityWindow: number
		/** Days in future iterations */
		iterationLength: number
		calendar: IterationCalendar
		pointValues: readonly number[]
		estimateBugsAndChores: boolean
		isPublic: boolean
		/** The board's absolute URL, shared when the board is public */
		url: string
		/** null for the public */
		memberCount: number | null
	}
	velocityData: VelocityDataPoint[]
	initialExpandedStory: number | null
	/** Everyone on the project for the owner and requester pickers; empty for viewers and the public */
	people: BoardPerson[]
	/** The signed-in member; null for the public */
	me: StoryOwner | null
	access: BoardAccess
	/** Viewers and the public */
	readOnly: boolean
	signedIn: boolean
}
