import type { Active, Announcements, Over, ScreenReaderInstructions, UniqueIdentifier } from '@dnd-kit/core'

const COLUMN_NAMES: Record<string, string> = {
	'current-column': 'Current / Backlog',
	'icebox-column': 'Icebox',
	'done-column': 'Done',
}

export const screenReaderInstructions: ScreenReaderInstructions = {
	draggable:
		'Press enter to open the story. To move it, press space, use the arrow keys, then press space to drop it or escape to cancel.',
}

/** What the announcements call a card or an epic, and the id of the column a card is in. */
export interface AnnouncedStory {
	title: string
	column?: string
}

/**
 * dnd-kit reads raw ids by default; this says the story title and the column instead.
 * `landsBy` gives the card or column it would really land by, itself for where it was; what it is over by default.
 */
export function storyAnnouncements(
	storyOf: (id: string) => AnnouncedStory | undefined,
	landsBy: (active: Active, over: Over) => UniqueIdentifier = (_, over) => over.id,
): Announcements {
	const name = (id: UniqueIdentifier) => storyOf(String(id))?.title ?? 'a story'
	const place = (id: UniqueIdentifier) => {
		const column = COLUMN_NAMES[String(id)]
		if (column) return `at the end of ${column}`
		const inColumn = COLUMN_NAMES[storyOf(String(id))?.column ?? '']
		return `next to ${name(id)}${inColumn ? ` in ${inColumn}` : ''}`
	}
	let hasMoved = false
	return {
		onDragStart: ({ active }) => {
			hasMoved = false
			return `Picked up ${name(active.id)}.`
		},
		onDragOver: ({ active, over }) => {
			// It starts over itself, and saying so would cut off "Picked up"
			if (over?.id === active.id && !hasMoved) return undefined
			hasMoved = true
			if (!over) return 'Not over a column.'
			const by = landsBy(active, over)
			if (by === active.id) return 'Back where it was.'
			const at = place(by)
			return `${at.charAt(0).toUpperCase()}${at.slice(1)}.`
		},
		onDragEnd: ({ active, over }) => {
			if (!over) return `Dropped ${name(active.id)}.`
			const by = landsBy(active, over)
			return `Dropped ${name(active.id)} ${by === active.id ? 'where it was' : place(by)}.`
		},
		onDragCancel: ({ active }) => `Moving ${name(active.id)} was cancelled.`,
	}
}
