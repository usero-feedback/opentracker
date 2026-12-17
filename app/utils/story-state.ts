import type { createTrackerDb, StoryState } from './tracker-db.server'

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
>

/**
 * The one state change path for the board buttons, the edit form and MCP. Keeps the invariant icebox = unscheduled = no
 * iteration: leaving the icebox puts the story in the current iteration, unscheduled sends it back. Passing the story's current
 * state repairs a story that broke the invariant and is otherwise a no-op.
 */
export async function applyStoryState(
	db: StateDb,
	storyId: string,
	from: { state: StoryState; iteration: number | null },
	to: StoryState,
): Promise<void> {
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
