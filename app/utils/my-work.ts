import { comparePosition, type Ordered } from './story-position'
import type { StoryState } from './tracker-db.server'

// Rework first, then what is in hand, then what waits on review, then what is next
export const MY_WORK_STATES = [
	'rejected',
	'started',
	'finished',
	'delivered',
	'unstarted',
] as const satisfies readonly StoryState[]
export type MyWorkState = (typeof MY_WORK_STATES)[number]

type OwnedStory = Ordered & { state: StoryState; owners: ReadonlyArray<{ userId: string | null }> }

export interface MyWorkGroup<T> {
	state: MyWorkState
	stories: T[]
}

/** Stories this person owns that aren't accepted or in the icebox, grouped by state in board order; empty groups are left out. */
export function groupMyWork<T extends OwnedStory>(stories: readonly T[], userId: string): MyWorkGroup<T>[] {
	return groupByWorkState(stories.filter(s => s.owners.some(o => o.userId === userId)))
}

/** The same for stories already known to be one person's. */
export function groupByWorkState<T extends Ordered & { state: StoryState }>(mine: readonly T[]): MyWorkGroup<T>[] {
	return MY_WORK_STATES.flatMap(state => {
		const inState = mine.filter(s => s.state === state).sort(comparePosition)
		return inState.length > 0 ? [{ state, stories: inState }] : []
	})
}

/** The first `limit` stories across the groups as each group's `shown`; `stories` stays whole for its count and points. */
export function windowMyWork<T>(
	groups: ReadonlyArray<MyWorkGroup<T>>,
	limit: number,
): { groups: Array<MyWorkGroup<T> & { shown: T[] }>; hidden: number } {
	let room = limit
	const windowed = groups.flatMap(group => {
		if (room <= 0) return []
		const shown = group.stories.slice(0, room)
		room -= shown.length
		return [{ ...group, shown }]
	})
	return { groups: windowed, hidden: Math.max(0, myWorkCount(groups) - limit) }
}

export function sumPoints(stories: ReadonlyArray<{ points: number | null }>): number {
	return stories.reduce((sum, s) => sum + (s.points ?? 0), 0)
}

export function myWorkCount(groups: ReadonlyArray<MyWorkGroup<unknown>>): number {
	return groups.reduce((n, g) => n + g.stories.length, 0)
}
