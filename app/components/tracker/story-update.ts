import type { Story } from './types'

/** The open story's fields that save on their own, by the name the board's update action takes. */
export type EditableField = 'title' | 'description' | 'storyType' | 'state' | 'points' | 'deadline' | 'proofUrl'

/** baseDescription is the text a description edit began from, so the server keeps task ticks saved meanwhile. */
export type StoryUpdate = Partial<Record<EditableField | 'baseDescription', string>>

/** The field's saved value as its control shows it. */
export function savedValue(field: EditableField, story: Story): string {
	switch (field) {
		case 'title':
			return story.title
		case 'description':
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
export function fieldUpdate(field: EditableField, value: string, baseline: string): StoryUpdate | null {
	const next = wireValue(field, value)
	if (next === wireValue(field, baseline)) return null
	// An emptied title keeps the saved one
	if (field === 'title' && next === '') return null
	if (field === 'description') return { description: next, baseDescription: baseline }
	return { [field]: next }
}

export function parsePoints(value: unknown): number | null {
	if (typeof value !== 'string' || !/^\d+$/.test(value)) return null
	return Number(value)
}
