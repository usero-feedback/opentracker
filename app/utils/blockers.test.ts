import { describe, expect, it } from 'vitest'
import { blockedText, isBlocked, openBlockers, waitChain, waitsOf, type StoryBlocker } from './blockers'

const blocker = (number: number, state: StoryBlocker['state']): StoryBlocker => ({ id: `s${number}`, number, title: 'x', state })

describe('blocked state', () => {
	it('is open in every state but accepted', () => {
		const states = ['unscheduled', 'unstarted', 'started', 'finished', 'delivered', 'rejected', 'accepted'] as const
		expect(openBlockers({ blockers: states.map((s, i) => blocker(i, s)) }).map(b => b.state)).toEqual(states.slice(0, -1))
	})

	it('comes from the note, a waiting story or both, and a story from an older server has neither list nor crash', () => {
		expect(isBlocked({ blockedReason: null })).toBe(false)
		expect(blockedText({ blockedReason: null })).toBeNull()
		expect(isBlocked({ blockedReason: 'Keys' })).toBe(true)
		expect(isBlocked({ blockedReason: null, blockers: [blocker(2, 'accepted')] })).toBe(false)
		expect(
			blockedText({ blockedReason: 'Keys', blockers: [blocker(2, 'accepted'), blocker(3, 'started'), blocker(5, 'rejected')] }),
		).toBe('Keys · Waiting for TR-3, TR-5')
	})
})

describe('waitChain', () => {
	const waits = waitsOf([
		[1, 2],
		[2, 3],
		[3, 4],
		[1, 4],
		[5, 5],
	] as const)

	it('finds the shortest way one story waits for another', () => {
		expect(waitChain<number>(waits, 1, 4)).toEqual([1, 4])
		expect(waitChain<number>(waits, 2, 4)).toEqual([2, 3, 4])
		expect(waitChain<number>(waits, 4, 1)).toBeNull()
		expect(waitChain<number>(waits, 9, 9)).toEqual([9])
	})
	it('ends on a loop already there', () => expect(waitChain<number>(waits, 5, 1)).toBeNull())
})
