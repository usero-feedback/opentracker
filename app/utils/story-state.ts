import type { CloseRefusal, createTrackerDb, StoryState } from './tracker-db.server'

export type StateDb = Pick<
	ReturnType<typeof createTrackerDb>,
	| 'currentIteration'
	| 'moveToIcebox'
	| 'scheduleStory'
	| 'updateStoryFields'
	| 'startStory'
	| 'finishStory'
	| 'deliverStory'
	| 'acceptStory'
	| 'rejectStory'
	| 'closeStory'
	| 'reopenStory'
>

// The one state change path (board, edit form, MCP); keeps icebox = unscheduled = no iteration and repairs a story that broke it.
// False when it didn't land: someone closed, moved or deleted the story since it was read
export async function applyStoryState(
	db: StateDb,
	storyId: string,
	from: { state: StoryState; iteration: number | null },
	to: StoryState,
): Promise<boolean> {
	if (to === 'closed') return (await db.closeStory(storyId)) === 'ok'
	if (from.state === 'closed') return to !== 'accepted' && db.reopenStory(storyId, to)
	if (to === 'unscheduled') {
		return from.state === 'unscheduled' && from.iteration === null ? true : db.moveToIcebox(storyId)
	}
	if (from.state === 'unscheduled' || from.iteration === null) {
		if (to === 'unstarted') return db.scheduleStory(storyId)
		if (!(await db.updateStoryFields(storyId, { iteration: await db.currentIteration() }))) return false
	} else if (to === 'unstarted') {
		return from.state === 'unstarted' ? true : db.updateStoryFields(storyId, { state: 'unstarted' })
	}
	if (from.state === to) return true
	switch (to) {
		case 'started':
			return db.startStory(storyId)
		case 'finished':
			return db.finishStory(storyId)
		case 'delivered':
			return db.deliverStory(storyId)
		case 'accepted':
			return db.acceptStory(storyId)
		case 'rejected':
			return db.rejectStory(storyId)
	}
}

export const REOPEN_FIRST = 'This story is closed. Reopen it first.'

/** Why a state can't be set, for the board and the MCP; null when it can. A closed story only reopens, so nobody restarts one unaware. */
export function stateRefusal(from: StoryState, to: StoryState): string | null {
	if (from === 'closed' && to !== 'closed' && to !== 'unscheduled') return REOPEN_FIRST
	return from === 'accepted' && to === 'closed' ? closeRefusalText('accepted') : null
}

export const STORY_GONE = 'Story not found'

export function closeRefusalText(refusal: CloseRefusal): string {
	switch (refusal) {
		case 'notFound':
			return STORY_GONE
		case 'accepted':
			return "This story is accepted, so it can't be closed."
		case 'closed':
			return 'This story is already closed.'
		case 'busy':
			return 'Someone else is changing this story. Try again.'
	}
}

// Board buttons, as validated by canTransition
export const ACTION_TO_STATE = {
	start: 'started',
	finish: 'finished',
	deliver: 'delivered',
	accept: 'accepted',
	reject: 'rejected',
	restart: 'started',
} as const satisfies Record<string, StoryState>

export type TransitionAction = keyof typeof ACTION_TO_STATE

export function isTransitionAction(action: unknown): action is TransitionAction {
	return typeof action === 'string' && Object.hasOwn(ACTION_TO_STATE, action)
}
