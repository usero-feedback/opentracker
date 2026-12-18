import { describe, expect, it } from 'vitest'
import { epicNameArg, epicProgress, moveToRank, placeAtRank, progressShares, type EpicStory } from './epics'

const story = (state: EpicStory['state'], points: number | null, type: EpicStory['type'] = 'feature'): EpicStory => ({
	state,
	points,
	type,
})
const off = { estimateBugsAndChores: false }
const on = { estimateBugsAndChores: true }

describe('epicProgress', () => {
	it('splits stories and points into accepted, in progress and unstarted', () => {
		const progress = epicProgress(
			[
				story('accepted', 5),
				story('started', 3),
				story('finished', 2),
				story('delivered', 1),
				story('rejected', 8),
				story('unstarted', 3),
				story('unscheduled', 2),
			],
			off,
		)
		expect(progress.stories).toEqual({ accepted: 1, inProgress: 4, unstarted: 2 })
		expect(progress.points).toEqual({ accepted: 5, inProgress: 14, unstarted: 5 })
		expect(progress.unestimated).toBe(0)
	})

	it('counts bug and chore points only when the project estimates them', () => {
		const stories = [story('accepted', 2), story('accepted', 4, 'bug'), story('unstarted', 1, 'chore')]
		expect(epicProgress(stories, off).points).toEqual({ accepted: 2, inProgress: 0, unstarted: 0 })
		expect(epicProgress(stories, on).points).toEqual({ accepted: 6, inProgress: 0, unstarted: 1 })
		expect(epicProgress(stories, off).stories).toEqual({ accepted: 2, inProgress: 0, unstarted: 1 })
	})

	it('counts what still needs an estimate: never a zero, a release, an accepted story or a type that takes none', () => {
		const stories = [
			story('unscheduled', null),
			story('unscheduled', 0),
			story('unscheduled', null, 'bug'),
			story('unscheduled', null, 'release'),
			story('accepted', null),
		]
		expect(epicProgress(stories, off).unestimated).toBe(1)
		expect(epicProgress(stories, on).unestimated).toBe(2)
	})
})

describe('progressShares', () => {
	it('follows points, or stories while nothing has any', () => {
		expect(progressShares(epicProgress([story('accepted', 1), story('started', 3)], off))).toEqual({
			accepted: 0.25,
			inProgress: 0.75,
		})
		expect(progressShares(epicProgress([story('accepted', null), story('unstarted', null)], off))).toEqual({
			accepted: 0.5,
			inProgress: 0,
		})
		expect(progressShares(epicProgress([], off))).toEqual({ accepted: 0, inProgress: 0 })
	})
})

describe('order', () => {
	const at = (...positions: number[]) => positions.map((position, i) => ({ id: `e${i}`, position }))
	/** The order after the save; the sort is stable, as the server's tie-break is. */
	const saveAt = (items: Array<{ id: string; position: number }>, id: string, rank: number) => {
		const others = items.filter(i => i.id !== id)
		const { position, shifted } = placeAtRank(others, rank)
		const moved = new Map(shifted.map(s => [s.id, s.position]))
		return [...others.map(o => ({ ...o, position: moved.get(o.id) ?? o.position })), { id, position }].sort(
			(a, b) => a.position - b.position,
		)
	}

	it('finds a position for every rank, and treats past the end as last', () => {
		expect(placeAtRank([], 1)).toEqual({ position: 1, shifted: [] })
		expect([1, 2, 3, 99].map(rank => placeAtRank(at(4, 6), rank).position)).toEqual([3, 5, 7, 7])
	})

	it('shows a drop where the server will put it, tied positions included', () => {
		for (const items of [at(0, 1, 2, 3), at(0, 0, 0, 0), at(0, 0, 1, 1)]) {
			for (const { id } of items) {
				for (let rank = 1; rank <= items.length; rank++) {
					expect(saveAt(items, id, rank).map(i => i.id)).toEqual(moveToRank(items, id, rank).map(i => i.id))
				}
			}
		}
	})

	it('keeps making room when the same gap is used over and over', () => {
		let items = at(1, 2, 3)
		for (let i = 0; i < 200; i++) {
			const id = items[2].id
			const expected = moveToRank(items, id, 2).map(e => e.id)
			items = saveAt(items, id, 2)
			expect(items.map(e => e.id)).toEqual(expected)
			expect(new Set(items.map(e => e.position)).size).toBe(3)
		}
	})

	it('pushes only as many down as it needs to', () => {
		expect(placeAtRank(at(0, 0, 1.5, 9), 2)).toEqual({
			position: 1,
			shifted: [
				{ id: 'e1', position: 2 },
				{ id: 'e2', position: 3 },
			],
		})
	})
})

describe('epicNameArg', () => {
	it('follows the label name rules', () => {
		expect(epicNameArg.parse('  Billing,  v2 ')).toBe('Billing v2')
		expect(epicNameArg.safeParse(' , ').success).toBe(false)
		expect(epicNameArg.safeParse('x'.repeat(101)).success).toBe(false)
	})
})
