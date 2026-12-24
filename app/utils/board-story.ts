import type { StoryDescription } from '~/live/descriptions'
import { taskProgress, type TaskProgress } from './tasks'
import type { Story } from './tracker-db.server'

// What a tab opened before boards came without descriptions shows in their place, as it can't draw a story with none.
// Saving over it is refused: the save says which text it replaces
const NOT_SENT = '…'

/** A story as pages get it: its tasks counted, its description left behind. */
export function boardStory<T extends { description: string }>(story: T): Omit<T, 'description'> & { tasks: TaskProgress | null } {
	return { ...story, description: NOT_SENT, tasks: taskProgress(story.description) }
}

/** The text boardStory leaves behind. */
export function descriptionOf({ id, updatedAt, description }: Pick<Story, 'id' | 'updatedAt' | 'description'>): StoryDescription {
	return { id, version: updatedAt.getTime(), text: description }
}
