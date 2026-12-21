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
export function compareCurrentOrder(a: Ordered & { state: StoryState }, b: Ordered & { state: StoryState }): number {
	const group = Number(!isWorkInProgress(a.state)) - Number(!isWorkInProgress(b.state))
	if (group !== 0) return group
	return comparePosition(a, b)
}

// Equal positions fall back to the story number, as list_stories and next_story order them, so every view agrees
export function comparePosition(a: Ordered, b: Ordered): number {
	return a.position - b.position || (a.number ?? 0) - (b.number ?? 0) || a.id.localeCompare(b.id)
}

export interface Ordered extends Positioned {
	id: string
	number?: number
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

/** Top of the target state's group: right after the last story, in display order, whose state ranks above it. */
export function transitionPosition(column: ReadonlyArray<Ordered & { state: StoryState }>, target: StoryState): number {
	const sorted = [...column].sort(compareCurrentOrder)
	const rank = STATE_PRIORITY[target]
	let lastAbove = -1
	sorted.forEach((story, i) => {
		if (STATE_PRIORITY[story.state] < rank) lastAbove = i
	})
	if (lastAbove === -1) return sorted.length > 0 ? sorted[0].position - 1 : 0
	const above = sorted[lastAbove].position
	const below = sorted.slice(lastAbove + 1)
	// Older rows can store unstarted stories above work in progress
	if (target === 'unstarted' && below.length > 0 && below[0].position <= above) return below[0].position - 1
	// Past any tie with the story above, so the next one down stays below
	return between(above, below.find(s => s.position > above)?.position)
}

export function endPosition(column: ReadonlyArray<Positioned>): number {
	return column.length > 0 ? Math.max(...column.map(s => s.position)) + 1 : 0
}

/** The end of a column for a story joining it; parallel appends read the same end, so the number's fraction keeps them apart in number order. */
export function appendPosition(column: ReadonlyArray<Positioned>, number: number): number {
	return endPosition(column) + (number % 1_000_000) / 1_000_000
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

// Current shows work in progress above unstarted stories, so a drop goes between neighbours in the dragged story's own
// group in display order; a drop across into the other group lands at its edge. overId null drops at the column's end.
export function dropNeighbours<T extends Ordered & { state: StoryState }>(
	column: readonly T[],
	draggedId: string,
	draggedState: StoryState,
	overId: string | null,
	placement: DropPlacement,
): { above: T | undefined; below: T | undefined } | null {
	const list = column.filter(s => s.id !== draggedId).sort(compareCurrentOrder)
	const overIndex = overId === null ? list.length : list.findIndex(s => s.id === overId)
	if (overIndex === -1) return null
	const slot = overId === null || placement === 'after' ? Math.min(overIndex + 1, list.length) : overIndex
	const wip = isWorkInProgress(draggedState)
	const wipCount = list.filter(s => isWorkInProgress(s.state)).length
	const group = list.filter(s => isWorkInProgress(s.state) === wip)
	const index = wip ? Math.min(slot, wipCount) : Math.max(0, slot - wipCount)
	return { above: group[index - 1], below: group[index] }
}

/** The stories right above and below a drop as the board will show it; `moved` is false when it ends up where it was. */
export function dropLanding<T extends Ordered & { state: StoryState }>(
	column: readonly T[],
	draggedId: string,
	draggedState: StoryState,
	overId: string | null,
	placement: DropPlacement,
): { above: T | undefined; below: T | undefined; moved: boolean } | null {
	const neighbours = dropNeighbours(column, draggedId, draggedState, overId, placement)
	if (!neighbours) return null
	const shown = [...column].sort(compareCurrentOrder)
	const others = shown.filter(s => s.id !== draggedId)
	const { above, below } = neighbours
	// Alone in its group, it goes above everything if in progress and below everything if not
	const alone = isWorkInProgress(draggedState) ? 0 : others.length
	const index = above ? others.indexOf(above) + 1 : below ? others.indexOf(below) : alone
	return { above: others[index - 1], below: others[index], moved: shown.findIndex(s => s.id === draggedId) !== index }
}

/** The position for a drop in Current; null when the target is not in the column. */
export function currentDropPosition(
	column: ReadonlyArray<Ordered & { state: StoryState }>,
	draggedId: string,
	draggedState: StoryState,
	overId: string | null,
	placement: DropPlacement,
): number | null {
	const neighbours = dropNeighbours(column, draggedId, draggedState, overId, placement)
	if (!neighbours) return null
	const { above, below } = neighbours
	if (above) return between(above.position, below?.position)
	return below ? below.position - 1 : endPosition(column.filter(s => s.id !== draggedId))
}

/** Neighbours closer than this have no safe room between them. */
export const MIN_GAP = 1e-7
// What makes a gap real; wide enough that opening one always leaves more than MIN_GAP
const REAL_GAP = 5 * MIN_GAP

/**
 * Opens a gap below `above`: the crowded positions after it (ascending, repeats allowed) spread evenly up to the next real gap.
 * Every one moves down the board and the lowest comes first, so saving them in turn never changes the order.
 */
export function spreadBelow(above: number, positions: readonly number[]): Array<{ from: number; to: number }> {
	const values = [...new Set(positions)]
	let crowded = 1
	while (crowded < values.length && (values[crowded] - above) / (crowded + 1) < REAL_GAP) crowded++
	const step = crowded < values.length ? (values[crowded] - above) / (crowded + 1) : 1
	return values
		.slice(0, crowded)
		.map((from, i) => ({ from, to: above + step * (i + 1) }))
		.reverse()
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
