import { describe, expect, it } from 'vitest'
import { changedStoryFields, parsePoints, type StoryDraft } from './story-update'
import type { Story } from './types'

const story: Story = {
	id: 's1',
	number: 1,
	title: 'Old title',
	description: 'Old description',
	type: 'feature',
	state: 'unstarted',
	points: 2,
	labels: [],
	commentCount: 0,
	priority: false,
	iteration: 1,
	position: 0,
	deadline: null,
	acceptedAt: null,
	blockedReason: null,
	startedAt: null,
	startedBy: null,
	proofUrl: null,
	createdAt: new Date(),
	updatedAt: new Date(),
}
const unchanged: StoryDraft = {
	description: 'Old description',
	storyType: 'feature',
	state: 'unstarted',
	points: '2',
	deadline: '',
	proofUrl: '',
}

describe('changedStoryFields', () => {
	it('never sends the title, so a title saved on blur survives', () => {
		expect(changedStoryFields(story, { ...unchanged, description: 'New' })).toEqual({ description: 'New' })
	})

	it('sends nothing when nothing changed', () => {
		expect(changedStoryFields(story, unchanged)).toEqual({})
	})

	it('clears points as an empty string and sends a release deadline', () => {
		expect(changedStoryFields(story, { ...unchanged, points: 'unestimated' })).toEqual({ points: '' })
		expect(
			changedStoryFields(story, { ...unchanged, storyType: 'release', points: 'unestimated', deadline: '2027-01-31' }),
		).toEqual({
			storyType: 'release',
			points: '',
			deadline: '2027-01-31',
		})
	})

	it('sends a new proof link trimmed, and an empty string to clear one', () => {
		expect(changedStoryFields(story, { ...unchanged, proofUrl: ' https://github.com/o/r/pull/1 ' })).toEqual({
			proofUrl: 'https://github.com/o/r/pull/1',
		})
		const linked = { ...story, proofUrl: 'https://preview.example.com' }
		expect(changedStoryFields(linked, { ...unchanged, proofUrl: 'https://preview.example.com' })).toEqual({})
		expect(changedStoryFields(linked, unchanged)).toEqual({ proofUrl: '' })
	})

	it('diffs against the story as editing began, so an agent finishing it meanwhile is not reverted', () => {
		const baseline: Story = { ...story, state: 'started', startedAt: new Date(), startedBy: 'claude-laptop' }
		const draft: StoryDraft = { ...unchanged, state: 'started', description: 'Typed while the agent worked' }
		const live: Story = { ...baseline, state: 'finished', proofUrl: 'https://github.com/o/r/pull/9' }
		expect(changedStoryFields(baseline, draft)).toEqual({ description: 'Typed while the agent worked' })
		// Diffing against the live story would send the stale state and clear the proof link
		expect(changedStoryFields(live, draft)).toEqual({
			description: 'Typed while the agent worked',
			state: 'started',
			proofUrl: '',
		})
	})
})

describe('parsePoints', () => {
	it('returns null for unestimated or junk instead of NaN', () => {
		expect(parsePoints('4')).toBe(4)
		expect(parsePoints('unestimated')).toBeNull()
		expect(parsePoints('')).toBeNull()
		expect(parsePoints(undefined)).toBeNull()
	})
})
