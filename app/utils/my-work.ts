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

export interface MyWorkGroup<T> {
	state: MyWorkState
	stories: T[]
}

/** Stories this person owns that aren't accepted or in the icebox, grouped by state in board order; empty groups are left out. */
export function groupMyWork<T extends { state: StoryState; position: number; owners: ReadonlyArray<{ userId: string | null }> }>(
	stories: readonly T[],
	userId: string,
): MyWorkGroup<T>[] {
	const mine = stories.filter(s => s.owners.some(o => o.userId === userId))
	return MY_WORK_STATES.flatMap(state => {
		const inState = mine.filter(s => s.state === state).sort((a, b) => a.position - b.position)
		return inState.length > 0 ? [{ state, stories: inState }] : []
	})
}

export function myWorkCount(groups: ReadonlyArray<MyWorkGroup<unknown>>): number {
	return groups.reduce((n, g) => n + g.stories.length, 0)
}
