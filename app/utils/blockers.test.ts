import { describe, expect, it } from 'vitest'
import {
	acceptQuestion,
	allBlockers,
	blockedText,
	isBlocked,
	openBlockers,
	sendClosedApart,
	waitChain,
	waitsOf,
	type StoryBlocker,
} from './blockers'

const blocker = (number: number, state: StoryBlocker['state']): StoryBlocker => ({ id: `s${number}`, number, title: 'x', state })

describe('blocked state', () => {
	it('is open in every state but accepted and closed', () => {
		const states = ['unscheduled', 'unstarted', 'started', 'finished', 'delivered', 'rejected', 'accepted', 'closed'] as const
		expect(openBlockers({ blockers: states.map((s, i) => blocker(i, s)) }).map(b => b.state)).toEqual(states.slice(0, -2))
	})

	it('sends closed blockers apart from the rest, and puts them back in number order', () => {
		const blockers = [blocker(2, 'started'), blocker(3, 'closed'), blocker(5, 'accepted')]
		const sent = sendClosedApart({ id: 'a', blockers })
		expect(sent).toEqual({ id: 'a', blockers: [blockers[0], blockers[2]], closedBlockers: [blockers[1]] })
		expect(allBlockers(sent)).toEqual(blockers)
		expect(sendClosedApart({ id: 'a' })).toEqual({ id: 'a' })
		expect(allBlockers({})).toEqual([])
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

	it('shortens what it names before accepting, so a browser never cuts off the question', () => {
		const long = Array.from({ length: 20 }, (_, i) => ({ ...blocker(i + 1, 'started'), title: '🎪 tent '.repeat(60) }))
		const question = acceptQuestion({ blockedReason: 'Keys\n\nand '.repeat(50), blockers: long }) ?? ''
		expect(question.length).toBeLessThan(700)
		expect(question).toMatch(/^This story is blocked:\nKeys and Keys .*…\nTR-1 🎪 tent/)
		expect(question).toMatch(/\n15 more\n\nAccept it anyway\?$/)
		expect(blockedText({ blockedReason: null, blockers: long.slice(0, 1) })).toContain(long[0].title)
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
