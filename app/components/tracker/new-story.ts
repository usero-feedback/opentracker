import { taskProgress } from '~/utils/tasks'
import { parsePoints } from './story-update'
import type { Story, StoryType } from './types'

/** What the add forms send for a new story. */
export type NewStoryForm = {
	type: 'create'
	id: string
	title: string
	description?: string
	storyType: StoryType
	points: string
	deadline?: string
	/** Any but 'null' means Current; the server picks the iteration and makes it unstarted */
	iterationId: 'current' | 'null'
}

// A fetcher per story, so adding several quickly never aborts one
export const createFetcherKey = (storyId: string) => `create-${storyId}`

/** The story as the board shows it until the server's copy is there. */
export function sentStory(form: NewStoryForm): Story {
	return {
		id: form.id,
		number: 0,
		pivotalId: null,
		title: form.title,
		tasks: taskProgress(form.description ?? ''),
		type: form.storyType,
		points: parsePoints(form.points),
		iteration: null,
		state: form.iterationId === 'null' ? 'unscheduled' : 'unstarted',
		labels: [],
		comments: [],
		commentCount: 0,
		priority: false,
		position: 999,
		deadline: form.storyType === 'release' && form.deadline ? form.deadline : null,
		acceptedAt: null,
		finishedAt: null,
		waitedDays: null,
		blockedReason: null,
		startedAt: null,
		startedBy: null,
		startedByPerson: null,
		startedByEmail: null,
		proofUrl: null,
		requestedBy: null,
		requestedByEmail: null,
		requestedById: null,
		owners: [],
		createdAt: new Date(),
		updatedAt: new Date(),
	}
}
