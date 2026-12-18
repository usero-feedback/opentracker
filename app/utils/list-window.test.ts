import { describe, expect, it } from 'vitest'
import { windowIterations } from './list-window'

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
		expect(windowIterations(all, 200, never)).toEqual({ shown: all, hidden: 0 })
	})

	it('shows everything when it fits', () => {
		const all = [iteration(1, 3, true), iteration(2, 4)]
		expect(windowIterations(all, 200, never)).toEqual({ shown: all, hidden: 0 })
	})

	it('keeps a collapsed iteration as a header without counting its cards', () => {
		const { shown, hidden } = windowIterations([iteration(1, 1, true), iteration(2, 500), iteration(3, 5)], 3, i => i.index === 2)
		expect(shown.map(i => [i.index, i.stories.length])).toEqual([
			[1, 1],
			[2, 500],
			[3, 3],
		])
		expect(hidden).toBe(2)
	})
})
