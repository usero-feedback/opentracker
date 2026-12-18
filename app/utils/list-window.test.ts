import { describe, expect, it } from 'vitest'
import { windowIterations, windowList } from './list-window'

describe('windowList', () => {
	const items = ['a', 'b', 'c', 'd', 'e']

	it('cuts at the limit but keeps a just-added item past it, uncounted in what is hidden', () => {
		expect(windowList(items, 2, item => item === 'e')).toEqual({ shown: ['a', 'b'], kept: ['e'], hidden: 2 })
	})

	it('lists an added item once, in place, when it is inside the limit', () => {
		expect(windowList(items, 5, item => item === 'e')).toEqual({ shown: items, kept: [], hidden: 0 })
	})
})

const iteration = (index: number, count: number, isCurrent = false) => ({
	index,
	isCurrent,
	stories: Array.from({ length: count }, (_, i) => `${index}-${i}`),
})
const never = () => false

describe('windowIterations', () => {
	it('shows the current iteration whole and cuts the backlog at the limit', () => {
		const { shown, hidden } = windowIterations(
			[iteration(1, 300, true), iteration(2, 150), iteration(3, 150), iteration(4, 10)],
			200,
			never,
			never,
		)
		expect(shown.map(i => [i.index, i.stories.length])).toEqual([
			[1, 300],
			[2, 150],
			[3, 50],
		])
		expect(hidden).toBe(110)
	})

	it('keeps an empty current iteration, whose header still shows its accepted points', () => {
		const all = [iteration(1, 0, true), iteration(2, 1)]
		expect(windowIterations(all, 200, never, never)).toEqual({ shown: all, kept: [], hidden: 0 })
	})

	it('shows everything when it fits', () => {
		const all = [iteration(1, 3, true), iteration(2, 4)]
		expect(windowIterations(all, 200, never, () => true)).toEqual({ shown: all, kept: [], hidden: 0 })
	})

	it('keeps just-added stories past the cut, from the iteration cut short and the ones after it', () => {
		const added = new Set(['2-4', '4-1'])
		const { shown, kept, hidden } = windowIterations(
			[iteration(1, 1, true), iteration(2, 5), iteration(3, 5), iteration(4, 2)],
			3,
			never,
			story => added.has(story),
		)
		expect(shown.map(i => [i.index, i.stories.length])).toEqual([
			[1, 1],
			[2, 3],
		])
		expect(kept).toEqual(['2-4', '4-1'])
		expect(hidden).toBe(7)
	})

	it('keeps a collapsed iteration as a header without counting its cards', () => {
		const { shown, hidden } = windowIterations(
			[iteration(1, 1, true), iteration(2, 500), iteration(3, 5)],
			3,
			i => i.index === 2,
			never,
		)
		expect(shown.map(i => [i.index, i.stories.length])).toEqual([
			[1, 1],
			[2, 500],
			[3, 3],
		])
		expect(hidden).toBe(2)
	})
})
