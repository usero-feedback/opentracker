import type { Story, StoryState, StoryType } from './types'

export interface StoryDraft {
	description: string
	storyType: StoryType
	state: StoryState
	points: string // '1' | '2' | '4' | '8' | 'unestimated'
	deadline: string
	proofUrl: string
}

export interface StoryUpdate {
	description?: string
	storyType?: StoryType
	state?: StoryState
	points?: string
	deadline?: string
	proofUrl?: string
}

// Only the fields the user changed since `story` (the snapshot taken when editing began), so concurrent edits survive
export function changedStoryFields(story: Story, draft: StoryDraft): StoryUpdate {
	const update: StoryUpdate = {}
	if (draft.description !== story.description) update.description = draft.description
	if (draft.storyType !== story.type) update.storyType = draft.storyType
	if (draft.state !== story.state) update.state = draft.state
	const points = draft.points === 'unestimated' ? '' : draft.points
	if (points !== (story.points?.toString() ?? '')) update.points = points
	const deadline = draft.storyType === 'release' ? draft.deadline : ''
	if (deadline !== (story.deadline ?? '')) update.deadline = deadline
	const proofUrl = draft.proofUrl.trim()
	if (proofUrl !== (story.proofUrl ?? '')) update.proofUrl = proofUrl
	return update
}

export function parsePoints(value: unknown): number | null {
	if (typeof value !== 'string' || !/^\d+$/.test(value)) return null
	return Number(value)
}
