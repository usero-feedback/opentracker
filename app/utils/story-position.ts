import type { StoryState } from './tracker-db.server'

// States shown in the Current column (current iteration and backlog)
export const CURRENT_COLUMN_STATES = [
	'unstarted',
	'started',
	'finished',
	'delivered',
	'rejected',
] as const satisfies readonly StoryState[]

export function isCurrentColumnState(state: StoryState): boolean {
	return (CURRENT_COLUMN_STATES as readonly StoryState[]).includes(state)
}

// Order within Current after a transition: delivered, finished, started, rejected, then unstarted
const STATE_PRIORITY: Record<StoryState, number> = {
	delivered: 0,
	finished: 1,
	started: 2,
	rejected: 3,
	unstarted: 4,
	unscheduled: 99,
	accepted: 99,
}

interface Positioned {
	position: number
}

/** Top of the target state's group: right after the last Current story whose state ranks above it. */
export function transitionPosition(column: ReadonlyArray<Positioned & { state: StoryState }>, target: StoryState): number {
	const sorted = [...column].sort((a, b) => a.position - b.position)
	const rank = STATE_PRIORITY[target]
	let lastAbove = -1
	sorted.forEach((story, i) => {
		if (STATE_PRIORITY[story.state] < rank) lastAbove = i
	})
	if (lastAbove === -1) return sorted.length > 0 ? sorted[0].position - 1 : 0
	return between(sorted[lastAbove].position, sorted[lastAbove + 1]?.position)
}

export function endPosition(column: ReadonlyArray<Positioned>): number {
	return column.length > 0 ? Math.max(...column.map(s => s.position)) + 1 : 0
}

export type DropPlacement = 'before' | 'after'

/**
 * Position for a story dropped before or after `overId` in a column (display order). The dragged story is ignored if it is in
 * the column already. Returns null when the target is not in the column.
 */
export function dropPosition(
	column: ReadonlyArray<Positioned & { id: string }>,
	draggedId: string,
	overId: string,
	placement: DropPlacement,
): number | null {
	const list = column.filter(s => s.id !== draggedId)
	const index = list.findIndex(s => s.id === overId)
	if (index === -1) return null
	const over = list[index].position
	if (placement === 'after') return between(over, list[index + 1]?.position)
	const prev = list[index - 1]?.position
	return prev === undefined || prev >= over ? over - 1 : (prev + over) / 2
}

/** Same column: the sortable list shows the card taking the target's slot, so moving down lands after it. */
export function sameColumnPlacement(column: ReadonlyArray<{ id: string }>, draggedId: string, overId: string): DropPlacement {
	const from = column.findIndex(s => s.id === draggedId)
	const to = column.findIndex(s => s.id === overId)
	return from !== -1 && from < to ? 'after' : 'before'
}

function between(prev: number, next: number | undefined): number {
	return next === undefined || next <= prev ? prev + 1 : (prev + next) / 2
}
