import type { Announcements, ScreenReaderInstructions, UniqueIdentifier } from '@dnd-kit/core'

const COLUMN_NAMES: Record<string, string> = {
	'current-column': 'Current / Backlog',
	'icebox-column': 'Icebox',
	'done-column': 'Done',
}

export const screenReaderInstructions: ScreenReaderInstructions = {
	draggable:
		'Press enter to open the story. To move it, press space, use the arrow keys, then press space to drop it or escape to cancel.',
}

// dnd-kit reads raw ids by default; say the story title and the column instead
export function storyAnnouncements(titleOf: (id: string) => string | undefined): Announcements {
	const name = (id: UniqueIdentifier) => {
		const key = String(id)
		return COLUMN_NAMES[key] ?? titleOf(key) ?? 'a story'
	}
	const where = (id: UniqueIdentifier) => {
		const key = String(id)
		return key in COLUMN_NAMES ? `into ${COLUMN_NAMES[key]}` : `next to ${name(id)}`
	}
	return {
		onDragStart: ({ active }) => `Picked up ${name(active.id)}.`,
		onDragOver: ({ active, over }) =>
			over ? `${name(active.id)} is over ${name(over.id)}.` : `${name(active.id)} is no longer over a list.`,
		onDragEnd: ({ active, over }) => (over ? `Dropped ${name(active.id)} ${where(over.id)}.` : `Dropped ${name(active.id)}.`),
		onDragCancel: ({ active }) => `Moving ${name(active.id)} was cancelled.`,
	}
}
