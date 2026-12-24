import type { Draft } from '~/utils/story-drafts'
import type { DescribedStory, Story } from './types'

/** The open story's fields that save on their own, by the name the board's update action takes. */
export type EditableField = 'title' | 'description' | 'storyType' | 'state' | 'points' | 'deadline' | 'proofUrl'

/** The base is the text an edit began from, so the server refuses to overwrite someone else's change made since. */
export type StoryUpdate = Partial<Record<EditableField | 'baseTitle' | 'baseDescription', string>> & { sent?: string[] }

/** The field's saved value as its control shows it. */
export function savedValue(field: EditableField, story: Story | DescribedStory): string {
	switch (field) {
		case 'title':
			return story.title
		case 'description':
			// Never a stand-in for one that has not loaded: an edit of that would replace a text nobody saw
			if (!('description' in story)) throw new Error('This description has not loaded')
			return story.description
		case 'storyType':
			return story.type
		case 'state':
			return story.state
		case 'points':
			return story.points?.toString() ?? 'unestimated'
		case 'deadline':
			return story.deadline ?? ''
		case 'proofUrl':
			return story.proofUrl ?? ''
	}
}

// What the action receives: '' clears points, a deadline or a proof link
function wireValue(field: EditableField, value: string): string {
	if (field === 'points') return value === 'unestimated' ? '' : value
	if (field === 'title' || field === 'proofUrl') return value.trim()
	return value
}

/**
 * The one-field update for an edit, or null when there is nothing to send. It diffs against the value the field had
 * when editing began, so a change someone else saved meanwhile is only replaced by a real edit.
 */
export function fieldUpdate(
	field: EditableField,
	{ text, base, sent }: Pick<Draft, 'text' | 'base' | 'sent'>,
): StoryUpdate | null {
	const next = wireValue(field, text)
	// Back where it began, but an earlier version that was sent may be saved by now
	if (next === wireValue(field, base) && sent.length === 0) return null
	// An emptied title keeps the saved one
	if (field === 'title' && next === '') return null
	if (field === 'title') return { title: next, baseTitle: base, sent }
	if (field === 'description') return { description: next, baseDescription: base, sent }
	return { [field]: next }
}

export function parsePoints(value: unknown): number | null {
	if (typeof value !== 'string' || !/^\d+$/.test(value)) return null
	return Number(value)
}
