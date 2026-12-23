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
export async function applyStoryState(
	db: StateDb,
	storyId: string,
	from: { state: StoryState; iteration: number | null },
	to: StoryState,
): Promise<void> {
	if (to === 'closed') {
		await db.closeStory(storyId)
		return
	}
	if (from.state === 'closed') {
		if (to !== 'accepted') await db.reopenStory(storyId, to)
		return
	}
	if (to === 'unscheduled') {
		if (from.state !== 'unscheduled' || from.iteration !== null) await db.moveToIcebox(storyId)
		return
	}
	if (from.state === 'unscheduled' || from.iteration === null) {
		if (to === 'unstarted') {
			await db.scheduleStory(storyId)
			return
		}
		await db.updateStoryFields(storyId, { iteration: await db.currentIteration() })
	} else if (to === 'unstarted') {
		if (from.state !== 'unstarted') await db.updateStoryFields(storyId, { state: 'unstarted' })
		return
	}
	if (from.state === to) return
	switch (to) {
		case 'started':
			await db.startStory(storyId)
			return
		case 'finished':
			await db.finishStory(storyId)
			return
		case 'delivered':
			await db.deliverStory(storyId)
			return
		case 'accepted':
			await db.acceptStory(storyId)
			return
		case 'rejected':
			await db.rejectStory(storyId)
			return
	}
}

export const REOPEN_FIRST = 'This story is closed. Reopen it first.'

/** Why a state can't be set, for the board and the MCP; null when it can. A closed story only reopens, so nobody restarts one unaware. */
export function stateRefusal(from: StoryState, to: StoryState): string | null {
	if (from === 'closed' && to !== 'closed' && to !== 'unscheduled') return REOPEN_FIRST
	return from === 'accepted' && to === 'closed' ? closeRefusalText('accepted') : null
}

export function closeRefusalText(refusal: CloseRefusal): string {
	switch (refusal) {
		case 'notFound':
			return 'Story not found'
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
