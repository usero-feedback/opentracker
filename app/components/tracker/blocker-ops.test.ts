import { describe, expect, it } from 'vitest'
import type { StoryBlocker } from '~/utils/blockers'
import { applyBlockerOps, blockerOpKey, isBlockerOpKey, parseBlockerOp, type BlockerOp } from './blocker-ops'

const story = (number: number): StoryBlocker => ({ id: `s${number}`, number, title: `Story ${number}`, state: 'started' })
const add = (id: string): BlockerOp => ({ type: 'addBlocker', storyId: 's', blocker: id })
const remove = (id: string): BlockerOp => ({ type: 'removeBlocker', storyId: 's', blockerId: id })

describe('applyBlockerOps', () => {
	it('shows every op on its way on top of the saved blockers, by number', () => {
		const shown = applyBlockerOps([story(3), story(5)], [story(1), story(3)], [add('s1'), remove('s5')])
		expect(shown.map(b => b.number)).toEqual([1, 3])
	})

	it('does not double one the reload already brought, and leaves out a story that has gone', () => {
		expect(applyBlockerOps([story(1)], [story(1)], [add('s1'), add('gone'), remove('s9')])).toEqual([story(1)])
	})
})

describe('blocker op keys', () => {
	it('gives each blocker on a story its own save', () => {
		expect(blockerOpKey(add('s1'))).toBe(blockerOpKey(remove('s1')))
		expect(blockerOpKey(add('s1'))).not.toBe(blockerOpKey(add('s2')))
		expect(isBlockerOpKey(blockerOpKey(add('s1')), 's')).toBe(true)
		expect(isBlockerOpKey(blockerOpKey(add('s1')), 'other')).toBe(false)
	})

	it('ignores other submissions', () => {
		expect(parseBlockerOp({ type: 'setBlocked', storyId: 's', reason: null })).toBeNull()
		expect(parseBlockerOp(add('s1'))).toEqual(add('s1'))
	})
})
