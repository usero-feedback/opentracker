import { describe, expect, it } from 'vitest'
import { acceptQuestion, blockedText, isBlocked, openBlockers, waitChain, waitsOf, type StoryBlocker } from './blockers'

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
	})

	it('says what blocks it on the card and before accepting: the note, then the open stories', () => {
		const one = { blockedReason: null, blockers: [blocker(2, 'accepted'), blocker(3, 'started')] }
		expect(blockedText(one)).toBe('Blocked by TR-3 x')
		expect(acceptQuestion(one)).toBe('This story is blocked by TR-3 x\n\nAccept it anyway?')
		const two = { ...one, blockers: [...one.blockers, blocker(5, 'rejected')] }
		expect(blockedText(two)).toBe('Blocked by TR-3 x, TR-5 x')
		expect(acceptQuestion(two)).toBe('This story is blocked by:\nTR-3 x\nTR-5 x\n\nAccept it anyway?')
		expect(blockedText({ blockedReason: 'Keys' })).toBe('Blocked: Keys')
		expect(acceptQuestion({ blockedReason: 'Keys' })).toBe('This story is blocked: Keys\n\nAccept it anyway?')
		expect(acceptQuestion({ ...one, blockedReason: 'Keys' })).toBe('This story is blocked:\nKeys\nTR-3 x\n\nAccept it anyway?')
		expect(acceptQuestion({ blockedReason: null })).toBeNull()
	})

	it('names five of a long list and counts the rest', () => {
		const many = { blockedReason: null, blockers: Array.from({ length: 20 }, (_, i) => blocker(i + 1, 'started')) }
		expect(blockedText(many)).toBe('Blocked by TR-1 x, TR-2 x, TR-3 x, TR-4 x, TR-5 x, 15 more')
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
