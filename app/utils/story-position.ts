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

/** Nobody has anything left to do: it is done, or it won't be. Neither column shows them and neither blocks another story. */
export const SETTLED_STATES = ['accepted', 'closed'] as const satisfies readonly StoryState[]

export function isSettled(state: string): boolean {
	return (SETTLED_STATES as readonly string[]).includes(state)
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
	closed: 99,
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

// Current shows work in progress above unstarted stories, so a drop goes between neighbours in the dragged story's own
// group in display order; a drop across into the other group lands at its edge. overId null drops at the column's end.
function dropGroup<T extends Ordered & { state: StoryState }>(
	column: readonly T[],
	draggedId: string,
	draggedState: StoryState,
	overId: string | null,
	placement: DropPlacement,
): { group: T[]; index: number } | null {
	const list = column.filter(s => s.id !== draggedId).sort(compareCurrentOrder)
	const overIndex = overId === null ? list.length : list.findIndex(s => s.id === overId)
	if (overIndex === -1) return null
	const slot = overId === null || placement === 'after' ? Math.min(overIndex + 1, list.length) : overIndex
	const wip = isWorkInProgress(draggedState)
	const wipCount = list.filter(s => isWorkInProgress(s.state)).length
	const group = list.filter(s => isWorkInProgress(s.state) === wip)
	return { group, index: wip ? Math.min(slot, wipCount) : Math.max(0, slot - wipCount) }
}

export function dropNeighbours<T extends Ordered & { state: StoryState }>(
	...drop: Parameters<typeof dropGroup<T>>
): { above: T | undefined; below: T | undefined } | null {
	const found = dropGroup(...drop)
	return found && { above: found.group[found.index - 1], below: found.group[found.index] }
}

export type BoardColumn = 'current' | 'icebox'

/** How many stories on each side a drop remembers. */
export const DROP_CONTEXT = 5

/** Where a story was dropped: the ones of its own group that stood above and below it, nearest first. */
export interface DropSpot {
	above: string[]
	below: string[]
	/** The position it had there, which settles it when two spots fit as well, as after its two neighbours swapped */
	at: number
}

export interface Drop extends DropSpot {
	from: BoardColumn
	column: BoardColumn
}

/** What a drop saw around it. Positions change under a drag; these find the same spot in the list as it is by then. */
export function dropSpot<T extends Ordered & { state: StoryState }>(...drop: Parameters<typeof dropGroup<T>>): DropSpot | null {
	const found = dropGroup(...drop)
	if (!found) return null
	const { group, index } = found
	const ids = group.map(s => s.id)
	const [last, next] = [group[index - 1]?.position, group[index]?.position]
	return {
		// Not `between`, which steps past a neighbour it has no room before
		at: last !== undefined && next !== undefined ? (last + next) / 2 : last !== undefined ? last + 1 : (next ?? 1) - 1,
		above: ids.slice(0, index).reverse().slice(0, DROP_CONTEXT),
		below: ids.slice(index, index + DROP_CONTEXT),
	}
}

// The slots among `others` that keep the most of what the drop saw on its right side
export function fittingSlots(others: ReadonlyArray<{ id: string }>, { above, below }: DropSpot): number[] {
	// At the very top every story from above is on the wrong side; each story passed on the way down changes that by one
	let wrong = others.filter(s => above.includes(s.id)).length
	let fewest = wrong
	let slots = [0]
	others.forEach(({ id }, i) => {
		wrong += Number(below.includes(id)) - Number(above.includes(id))
		if (wrong < fewest) {
			fewest = wrong
			slots = []
		}
		if (wrong === fewest) slots.push(i + 1)
	})
	return slots
}

/**
 * The spot's index among `peers`, the story's group without it: where the fewest of the stories the drop saw are on the wrong
 * side, so one that has moved away since doesn't take the spot along. Null leaves the story where it is.
 */
export function dropSlot(peers: ReadonlyArray<{ id: string; position: number }>, id: string, spot: DropSpot): number | null {
	const others = peers.filter(s => s.id !== id)
	const own = peers.findIndex(s => s.id === id)
	// Nothing it saw is left in this group, so there is no spot to go to
	if (own !== -1 && !others.some(s => spot.above.includes(s.id) || spot.below.includes(s.id))) return null
	const slot = spotSlot(others, spot)
	return slot === own ? null : slot
}

/** The spot's index among `others` as they stand now. */
function spotSlot(others: ReadonlyArray<{ id: string; position: number }>, spot: DropSpot): number {
	const slots = fittingSlots(others, spot)
	const byPosition = others.filter(s => s.position < spot.at).length
	const nearest = slots.reduce((a, b) => (Math.abs(b - byPosition) < Math.abs(a - byPosition) ? b : a))
	// Dropped at either end, it goes very first or last, whatever joined since
	return spot.above.length === 0 ? slots[0] : spot.below.length === 0 ? slots[slots.length - 1] : nearest
}

/** Which way a story now at index `slot` among `others` has gone since it stood at `start`; null when it is back there. */
export function moveDirection(
	others: ReadonlyArray<{ id: string; position: number }>,
	slot: number,
	start: DropSpot,
): 'up' | 'down' | null {
	const from = spotSlot(others, start)
	return slot === from ? null : slot < from ? 'up' : 'down'
}

/** Whether a story just dropped is somewhere that fits, though others have been shifted since. */
export function fitsDrop(peers: ReadonlyArray<{ id: string }>, id: string, spot: DropSpot): boolean {
	return fittingSlots(
		peers.filter(s => s.id !== id),
		spot,
	).includes(peers.findIndex(s => s.id === id))
}

export const columnOfState = (state: StoryState): BoardColumn | null =>
	state === 'unscheduled' ? 'icebox' : isCurrentColumnState(state) ? 'current' : null

/** The story's state once in `column`, and its group there in display order. */
export function groupIn<T extends Ordered & { state: StoryState }>(
	stories: readonly T[],
	story: T,
	column: BoardColumn,
): { state: StoryState; peers: T[] } {
	const state = column === 'icebox' ? 'unscheduled' : story.state === 'unscheduled' ? 'unstarted' : story.state
	const peers = stories
		.filter(s => columnOfState(s.state) === column && isWorkInProgress(s.state) === isWorkInProgress(state))
		.sort(compareCurrentOrder)
	return { state, peers }
}

/** What a drop changes, as the server will save it: the story, and any it moves down to make room. Empty when it is there already. */
export function applyDrop<T extends Ordered & { state: StoryState }>(stories: readonly T[], id: string, drop: Drop): T[] {
	const story = stories.find(s => s.id === id)
	const now = story && columnOfState(story.state)
	if (!story || !now || (drop.from === drop.column && now !== drop.column)) return []
	const { state, peers } = groupIn(stories, story, drop.column)
	const slot = dropSlot(peers, id, drop)
	if (slot === null) return []
	const others = peers.filter(s => s.id !== id)
	const above = others[slot - 1]
	let after = others.slice(slot)
	const shifted: T[] = []
	if (above && after.length > 0 && after[0].position - above.position < MIN_GAP) {
		const spread = new Map(
			spreadBelow(
				above.position,
				after.map(s => s.position),
			).map(({ from, to }) => [from, to]),
		)
		after = after.map(s => ({ ...s, position: spread.get(s.position) ?? s.position }))
		shifted.push(...after.filter((s, i) => s.position !== others[slot + i].position))
	}
	const below = after.at(0)
	const position = above
		? between(above.position, below?.position)
		: below
			? below.position - 1
			: endPosition(stories.filter(s => s.id !== id && columnOfState(s.state) === drop.column))
	return [{ ...story, state, position }, ...shifted]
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
