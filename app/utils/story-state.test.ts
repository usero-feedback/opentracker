import { describe, expect, it } from 'vitest'
import { applyStoryState, type StateDb } from './story-state'
import type { StoryState } from './tracker-db.server'

const CURRENT = 5

type Call = [string, ...unknown[]]

function fakeDb() {
	const calls: Call[] = []
	const record =
		(name: string) =>
		async (...args: unknown[]) => {
			calls.push([name, ...args.slice(1)])
			return true
		}
	const db: StateDb = {
		currentIteration: async () => CURRENT,
		moveToIcebox: record('moveToIcebox'),
		scheduleStory: record('scheduleStory'),
		updateStoryFields: record('updateStoryFields'),
		startStory: record('startStory'),
		finishStory: record('finishStory'),
		deliverStory: record('deliverStory'),
		acceptStory: record('acceptStory'),
		rejectStory: record('rejectStory'),
		closeStory: async (...args) => {
			await record('closeStory')(...args)
			return 'ok'
		},
		reopenStory: record('reopenStory'),
	}
	return { db, calls }
}

async function run(from: { state: StoryState; iteration: number | null }, to: StoryState): Promise<Call[]> {
	const { db, calls } = fakeDb()
	await applyStoryState(db, 's1', from, to)
	return calls
}

describe('applyStoryState', () => {
	const icebox = { state: 'unscheduled' as const, iteration: null }
	const current = (state: StoryState) => ({ state, iteration: 2 })

	it('puts an icebox story in the current iteration before starting or accepting it', async () => {
		expect(await run(icebox, 'started')).toEqual([['updateStoryFields', { iteration: CURRENT }], ['startStory']])
		expect(await run(icebox, 'accepted')).toEqual([['updateStoryFields', { iteration: CURRENT }], ['acceptStory']])
	})

	it('schedules an icebox story as unstarted at the bottom of the backlog', async () => {
		expect(await run(icebox, 'unstarted')).toEqual([['scheduleStory']])
	})

	it('sends a story back to the icebox, which clears its iteration', async () => {
		expect(await run(current('started'), 'unscheduled')).toEqual([['moveToIcebox']])
		expect(await run(current('accepted'), 'unscheduled')).toEqual([['moveToIcebox']])
	})

	it('keeps the iteration for transitions inside Current', async () => {
		expect(await run(current('started'), 'finished')).toEqual([['finishStory']])
		expect(await run(current('finished'), 'delivered')).toEqual([['deliverStory']])
		expect(await run(current('delivered'), 'rejected')).toEqual([['rejectStory']])
		expect(await run(current('rejected'), 'started')).toEqual([['startStory']])
		expect(await run(current('started'), 'unstarted')).toEqual([['updateStoryFields', { state: 'unstarted' }]])
	})

	it('closes from anywhere, and leaves closed only by reopening, never straight to accepted', async () => {
		expect(await run(icebox, 'closed')).toEqual([['closeStory']])
		expect(await run(current('started'), 'closed')).toEqual([['closeStory']])
		expect(await run(current('closed'), 'unscheduled')).toEqual([['reopenStory', 'unscheduled']])
		expect(await run(current('closed'), 'unstarted')).toEqual([['reopenStory', 'unstarted']])
		expect(await run(current('closed'), 'accepted')).toEqual([])
	})

	it('is a no-op for the same state, and repairs a story that broke the invariant', async () => {
		expect(await run(current('started'), 'started')).toEqual([])
		expect(await run(icebox, 'unscheduled')).toEqual([])
		expect(await run({ state: 'started', iteration: null }, 'started')).toEqual([['updateStoryFields', { iteration: CURRENT }]])
		expect(await run({ state: 'unscheduled', iteration: 3 }, 'unscheduled')).toEqual([['moveToIcebox']])
		expect(await run({ state: 'unstarted', iteration: null }, 'unstarted')).toEqual([['scheduleStory']])
	})
})
