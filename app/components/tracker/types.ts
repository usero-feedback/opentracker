import type { StoryDescription } from '~/live/descriptions'
import type { Story as StoredStory, StoryType, StoryState, Label, Comment } from '~/utils/tracker-db.server'
import type { BoardAccess } from '~/utils/board-access'
import type { EpicSummary } from '~/utils/epics'
import type { BoardPerson, StoryOwner } from '~/utils/owners'
import type { IterationCalendar } from '~/utils/iterations'
import type { TaskProgress } from '~/utils/tasks'

export type { StoryType, StoryState, Label, Comment, BoardPerson, StoryOwner }

/** A story as pages get it. Its description loads apart: see useDescription */
export interface Story extends Omit<StoredStory, 'description'> {
	/** What its card shows of the description; null when it has no tasks */
	tasks: TaskProgress | null
	/** Days a finished or delivered story had waited when the page loaded; null before the first */
	waitedDays: number | null
}

/** A story whose description has loaded, so it can be edited. */
export type DescribedStory = Story & { description: string }

export interface TrackerLoaderData {
	currentStories: Story[]
	iceboxStories: Story[]
	/** Accepted in the current iteration */
	acceptedStories: Story[]
	/** The newest accepted stories, loaded only with ?view=done */
	doneStories: Story[] | null
	/** Which those are */
	doneWindow: {
		limit: number
		/** The oldest iteration sent; null when everything is */
		from: number | null
		hidden: number
		/** Points of the iterations with stories left out */
		points: Record<number, number>
	} | null
	labels: Label[]
	/** In priority order */
	epics: EpicSummary[]
	/** The accepted stories of the epic named in ?epic= */
	epicAccepted: { epicId: string; stories: Story[] } | null
	stats: {
		currentCount: number
		iceboxCount: number
		doneCount: number
	}
	project: {
		name: string
		/** Manual velocity if set, else the average over velocityWindow iterations */
		velocity: number
		velocityOverride: number | null
		computedVelocity: number
		/** Whether an iteration before this one has accepts, so there is an average to report; missing from a server from before the bars moved */
		measured?: boolean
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
	/** Always empty: the report's bars come from /burnup. A tab from before they did can't draw a board without it */
	velocityData: never[]
	/** The story named in ?story=, by number even when the link has its id */
	linkedNumber: number | null
	/** That story itself when none of the lists above has it: one accepted in an earlier iteration */
	linkedStory: Story | null
	/** That story when it is closed, so in no list. Apart from linkedStory, as a tab opened before stories could close can't draw it; missing from a server that old */
	closedStory?: Story | null
	/** The description of the story named in ?story=; missing from a server from before boards came without them */
	openDescription?: StoryDescription | null
	/** ?story= names a story this project doesn't have; existed once, or never did */
	missingStory: { number: number | null; existed: boolean } | null
	/** Everyone on the project for the owner and requester pickers; empty for viewers and the public */
	people: BoardPerson[]
	/** The signed-in member; null for the public */
	me: StoryOwner | null
	access: BoardAccess
	/** Viewers and the public */
	readOnly: boolean
	signedIn: boolean
}
