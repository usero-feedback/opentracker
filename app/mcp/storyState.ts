import type { createTrackerDb, StoryState } from '~/utils/tracker-db.server'

/** The board's current column; it drags stories out of the icebox into iteration 1. */
export const CURRENT_ITERATION = 1

export type StateDb = Pick<
	ReturnType<typeof createTrackerDb>,
	'moveToIteration' | 'updateStoryFields' | 'startStory' | 'finishStory' | 'deliverStory' | 'acceptStory' | 'rejectStory'
>

/**
 * Moves a story to a state the way the board does: leaving the icebox puts it in the current iteration, going back clears it.
 * Also repairs a story whose iteration disagrees with its state, so passing its current state is a safe no-op otherwise.
 */
export async function applyStoryState(
	db: StateDb,
	storyId: string,
	from: { state: StoryState; iteration: number | null },
	to: StoryState,
): Promise<void> {
	if (to === 'unscheduled') {
		if (from.state !== 'unscheduled' || from.iteration !== null) await db.moveToIteration(storyId, null)
		return
	}
	if (to === 'unstarted') {
		if (from.iteration === null) await db.moveToIteration(storyId, CURRENT_ITERATION)
		else if (from.state !== 'unstarted') await db.updateStoryFields(storyId, { state: 'unstarted' })
		return
	}
	if (from.iteration === null) await db.updateStoryFields(storyId, { iteration: CURRENT_ITERATION })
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
