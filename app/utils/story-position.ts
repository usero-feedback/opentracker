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

export const WORK_IN_PROGRESS_STATES = ['started', 'finished', 'delivered', 'rejected'] as const satisfies readonly StoryState[]

export function isWorkInProgress(state: string): boolean {
	return (WORK_IN_PROGRESS_STATES as readonly string[]).includes(state)
}

// Current shows work in progress above unstarted stories whatever the stored positions say, then position order
export function compareCurrentOrder(
	a: Positioned & { state: StoryState; id: string },
	b: Positioned & { state: StoryState; id: string },
): number {
	const group = Number(!isWorkInProgress(a.state)) - Number(!isWorkInProgress(b.state))
	if (group !== 0) return group
	return a.position - b.position || a.id.localeCompare(b.id)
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

// Position for a drop before or after `overId` (the dragged story itself ignored); null when the target is not in the column.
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

// Current keeps work in progress above unstarted stories, as Pivotal does, so a drop across that line lands at its edge.
export function keepWorkInProgressFirst(
	column: ReadonlyArray<Positioned & { id: string; state: StoryState }>,
	draggedId: string,
	draggedState: StoryState,
	order: number,
): number {
	const list = column.filter(s => s.id !== draggedId).sort((a, b) => a.position - b.position)
	if (draggedState === 'unstarted') {
		const lastIndex = list.reduce((found, s, i) => (s.state === 'unstarted' ? found : i), -1)
		const last = list[lastIndex]
		return last && order <= last.position ? between(last.position, list[lastIndex + 1]?.position) : order
	}
	const firstIndex = list.findIndex(s => s.state === 'unstarted')
	const first = list[firstIndex]
	if (!first || order < first.position) return order
	const prev = list[firstIndex - 1]?.position
	return prev === undefined || prev >= first.position ? first.position - 1 : (prev + first.position) / 2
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
