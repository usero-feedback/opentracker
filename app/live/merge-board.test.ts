import { describe, expect, it } from 'vitest'
import type { BoardChanges, LinkedFields, Story, TrackerLoaderData } from '~/components/tracker/types'
import type { StoryState } from '~/utils/tracker-db.server'
import { canPatch, mergeBoard } from './merge-board'

// board-changes.test.ts holds merged boards to fresh ones; these are the cases with a reason of their own

const at = (day: number) => new Date(Date.UTC(2026, 11, day))

function card(number: number, state: StoryState = 'unstarted', more: Partial<Story> = {}): Story {
	return {
		id: `s${number}`,
		number,
		title: `Story ${number}`,
		state,
		position: number,
		acceptedAt: state === 'accepted' ? at(number) : null,
		updatedAt: at(1),
		...more,
	} as Story
}

const board = (more: Partial<TrackerLoaderData> = {}) =>
	({
		currentStories: [card(1), card(2), card(3)],
		iceboxStories: [card(4, 'unscheduled')],
		acceptedStories: [card(6, 'accepted'), card(5, 'accepted')],
		doneStories: null,
		doneWindow: null,
		epicAccepted: null,
		labels: [],
		stats: { currentCount: 3, iceboxCount: 1, doneCount: 9 },
		project: { name: 'Acme', velocity: 7, computedVelocity: 7 },
		velocityData: [],
		linkedNumber: null,
		openDescription: null,
		linkedStory: null,
		closedStory: null,
		missingStory: null,
		access: 'member',
		signedIn: true,
		me: { userId: 'ana', email: 'ana@example.com', name: null, initials: 'A' },
		iteration: 3,
		...more,
	}) as unknown as TrackerLoaderData

const changes = (more: Partial<BoardChanges> = {}): BoardChanges => ({
	currentStories: [],
	iceboxStories: [],
	acceptedStories: [],
	unlisted: [],
	gone: [],
	descriptions: [],
	labels: [],
	totals: null,
	linked: null,
	reader: { access: 'member', userId: 'ana', signedIn: true },
	iteration: 3,
	...more,
})

const numbers = (stories: readonly Story[] | undefined) => stories?.map(s => s.number)

describe('a changed story', () => {
	it('goes where its state and position say, out of the list it was in', () => {
		const merged = mergeBoard(
			board(),
			changes({ currentStories: [card(4, 'started', { position: 1.5 })], iceboxStories: [card(1, 'unscheduled')] }),
			'',
		)
		expect(numbers(merged?.currentStories)).toEqual([4, 2, 3])
		expect(numbers(merged?.iceboxStories)).toEqual([1])
		expect(merged?.stats).toEqual({ currentCount: 3, iceboxCount: 1, doneCount: 9 })
	})

	it('stands in number order beside one at the same position', () => {
		const merged = mergeBoard(board(), changes({ currentStories: [card(3, 'unstarted', { position: 1 })] }), '')
		expect(numbers(merged?.currentStories)).toEqual([1, 3, 2])
	})

	it('brings velocity and the count for Done when it was accepted', () => {
		const totals = { velocity: 8, computedVelocity: 8, measured: true, doneCount: 10 }
		const merged = mergeBoard(board(), changes({ acceptedStories: [card(7, 'accepted')], totals }), '')
		expect(numbers(merged?.acceptedStories)).toEqual([7, 6, 5])
		expect(merged?.stats.doneCount).toBe(10)
		expect(merged?.project).toEqual({ name: 'Acme', velocity: 8, computedVelocity: 8, measured: true })
	})

	it('leaves the board when it closed, was accepted long ago or is gone', () => {
		const merged = mergeBoard(board(), changes({ unlisted: ['s1', 's2'], gone: ['s4', 'never-here'] }), '')
		expect(numbers(merged?.currentStories)).toEqual([3])
		expect(numbers(merged?.iceboxStories)).toEqual([])
	})
})

describe('everything else', () => {
	it('stays the same object, in lists that are always new', () => {
		const before = board()
		const merged = mergeBoard(before, changes({ currentStories: [card(2)] }), '')
		expect(merged?.currentStories[0]).toBe(before.currentStories[0])
		expect(merged?.currentStories[1]).not.toBe(before.currentStories[1])
		for (const list of ['currentStories', 'iceboxStories', 'acceptedStories'] as const) {
			expect(merged?.[list]).not.toBe(before[list])
		}
		expect(merged?.iceboxStories[0]).toBe(before.iceboxStories[0])
	})

	it('loses a blocker that is gone, though nobody named the story that waited: it may have begun waiting as the other was deleted', () => {
		const blocker = (number: number, state: StoryState) => ({ id: `s${number}`, number, title: '', state })
		const waiting = [
			card(1, 'unstarted', { blockers: [blocker(4, 'unscheduled')] }),
			card(2, 'unstarted', {
				blockers: [blocker(3, 'unstarted'), blocker(4, 'unscheduled')],
				closedBlockers: [blocker(9, 'closed')],
			}),
			card(3, 'unstarted', { blockers: [blocker(2, 'unstarted')] }),
		]
		const merged = mergeBoard(board({ currentStories: waiting }), changes({ gone: ['s4'] }), '')
		expect(merged?.currentStories[0]).not.toHaveProperty('blockers')
		expect(numbers(merged?.currentStories[1].blockers as Story[])).toEqual([3])
		expect(merged?.currentStories[1].closedBlockers).toHaveLength(1)
		expect(merged?.currentStories[2]).toBe(waiting[2])
	})
})

describe('a full load is needed', () => {
	it.each(['?view=done', '?view=epics', '?epic=e1', '?view=current&epic=e1'])('on %s', search => {
		expect(mergeBoard(board(), changes(), search)).toBeNull()
	})

	it.each([
		['reopened', { currentStories: [card(5)] }],
		['deleted', { gone: ['s5'] }],
		['from an iteration that has ended', { unlisted: ['s5'] }],
	])('when a story it has as accepted is %s, since velocity counted it', (_, answer) => {
		expect(mergeBoard(board(), changes(answer), '')).toBeNull()
	})

	it.each<[string, Partial<BoardChanges>]>([
		['someone who signed out in another tab', { reader: { access: 'public', userId: null, signedIn: false } }],
		['someone else', { reader: { access: 'member', userId: 'bo', signedIn: true } }],
		['another role', { reader: { access: 'viewer', userId: 'ana', signedIn: true } }],
		['the next iteration', { iteration: 4 }],
	])('when the answer is for %s', (_, answer) => {
		expect(mergeBoard(board(), changes({ currentStories: [card(2)], ...answer }), '')).toBeNull()
	})

	it('for a board that doesn’t say which iteration it is from', () => {
		expect(mergeBoard(board({ iteration: undefined }), changes(), '')).toBeNull()
	})

	it('when the open story is gone, to say so', () => {
		expect(mergeBoard(board({ linkedNumber: 1 }), changes({ gone: ['s1'] }), '?story=1')).toBeNull()
	})

	it.each(['?story=9', '?story=s9'])('when the open story is closed, so on no list, and gone: %s', search => {
		const closed = board({ linkedNumber: 9, closedStory: card(9, 'closed') })
		expect(mergeBoard(closed, changes({ gone: ['s9'] }), search)).toBeNull()
		expect(mergeBoard(closed, changes({ gone: ['s4'] }), search)?.closedStory).toBe(closed.closedStory)
	})

	it('when the open story is nowhere it has', () => {
		expect(mergeBoard(board(), changes(), '?story=77')).toBeNull()
	})
})

describe('asking what changed', () => {
	it.each([
		['', true],
		['?view=icebox', true],
		['?view=mine&story=2', true],
		['?story=s6', true],
		['?story=77', false],
		['?view=done', false],
		['?view=epics', false],
		['?epic=e1', false],
	])('at %s is worth it: %s', (search, isWorthIt) => {
		expect(canPatch(board(), search)).toBe(isWorthIt)
	})

	it('is worth it with an old or closed story open on its own', () => {
		expect(canPatch(board({ linkedStory: card(77, 'accepted') }), '?story=77')).toBe(true)
		expect(canPatch(board({ closedStory: card(78, 'closed') }), '?story=78')).toBe(true)
	})
})

describe('the open story', () => {
	const text = (number: number, version = 1) => ({ id: `s${number}`, version, text: 'Words' })
	const linked = (more: Partial<LinkedFields>): LinkedFields => ({
		linkedNumber: null,
		openDescription: null,
		linkedStory: null,
		closedStory: null,
		...more,
	})

	it('keeps its description when another changed, and gets the new one when it did', () => {
		const before = board({ linkedNumber: 2, openDescription: text(2) })
		expect(mergeBoard(before, changes({ currentStories: [card(1)] }), '?story=2')?.openDescription).toBe(before.openDescription)
		const answer = changes({ currentStories: [card(2)], linked: linked({ linkedNumber: 2, openDescription: text(2, 5) }) })
		expect(mergeBoard(before, answer, '?story=2')?.openDescription).toEqual(text(2, 5))
	})

	it('opened since the board loaded is linked, and its card asks for the description', () => {
		const before = board({ linkedNumber: 2, openDescription: text(2) })
		expect(mergeBoard(before, changes(), '?story=s3')).toMatchObject({ linkedNumber: 3, openDescription: null })
		expect(mergeBoard(before, changes(), '')).toMatchObject({ linkedNumber: null, openDescription: null })
	})

	it.each(['linkedStory', 'closedStory'] as const)(
		'on no list, as %s, loses a blocker that is gone though nobody named it',
		field => {
			const blockers = [3, 4].map(number => ({ id: `s${number}`, number, title: '', state: 'started' as const }))
			const apart = card(9, field === 'linkedStory' ? 'accepted' : 'closed', { blockers })
			const merged = mergeBoard(board({ linkedNumber: 9, [field]: apart }), changes({ gone: ['s4'] }), '?story=9')
			expect(merged?.[field]?.blockers?.map(b => b.number)).toEqual([3])
		},
	)

	it('comes apart once someone closes it, and stays there', () => {
		const closed = card(2, 'closed')
		const answer = changes({
			unlisted: ['s2'],
			linked: linked({ linkedNumber: 2, openDescription: text(2), closedStory: closed }),
		})
		const merged = mergeBoard(board(), answer, '?story=2')
		expect(numbers(merged?.currentStories)).toEqual([1, 3])
		expect(merged?.closedStory).toBe(closed)
		if (!merged) throw new Error('merged')
		expect(mergeBoard(merged, changes({ currentStories: [card(1)] }), '?story=2')).toMatchObject({
			linkedNumber: 2,
			closedStory: closed,
			openDescription: text(2),
		})
		expect(mergeBoard(merged, changes(), '')?.closedStory).toBeNull()
	})
})
