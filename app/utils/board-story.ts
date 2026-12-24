import type { StoryDescription } from '~/live/descriptions'
import { taskProgress, type TaskProgress } from './tasks'
import type { Story } from './tracker-db.server'
import { daysWaited } from './waiting'

// What a tab opened before boards came without descriptions shows in their place, as it can't draw a story with none.
// The board's action refuses a save that began from it, or from a tab so old that it doesn't say what it began from
const NOT_SENT = 'Reload this page to see this description.'

/** A story as pages get it: its tasks and its days of waiting counted, its description left behind. */
export function boardStory<T extends { description: string; finishedAt: Date | null; rejectedAt?: Date | null }>(
	story: T,
): Omit<T, 'description'> & { tasks: TaskProgress | null; waitedDays: number | null } {
	const waitedDays = daysWaited(story.finishedAt, new Date())
	// Only agents are told the reason of a reject, so no page needs its time
	return { ...story, description: NOT_SENT, rejectedAt: undefined, tasks: taskProgress(story.description), waitedDays }
}

/** The text boardStory leaves behind. */
export function descriptionOf({ id, updatedAt, description }: Pick<Story, 'id' | 'updatedAt' | 'description'>): StoryDescription {
	return { id, version: updatedAt.getTime(), text: description }
}
