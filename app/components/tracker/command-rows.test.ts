import { describe, expect, it } from 'vitest'
import { countOf, guessed, placeOf, startsWords, storyActions } from './command-rows'
import type { StoryState, StoryType } from './types'

const member = { readOnly: false, pointValues: [0, 1, 2], estimateBugsAndChores: false, canMove: true }
const story = (state: StoryState, points: number | null = 1, type: StoryType = 'feature') => ({ state, points, type, number: 7 })
const labels = (...args: Parameters<typeof storyActions>) => storyActions(...args).map(a => a.label)
const COPIES = ['Copy TR-7', 'Copy link']

describe('storyActions', () => {
	it('are what the card has buttons for', () => {
		expect(labels(story('unstarted'), member)).toEqual(['Start', 'Move', ...COPIES])
		expect(labels(story('started'), member)).toEqual(['Finish', 'Move', ...COPIES])
		expect(labels(story('finished'), member)).toEqual(['Deliver', 'Move', ...COPIES])
		expect(labels(story('delivered'), member)).toEqual(['Accept', 'Reject', 'Move', ...COPIES])
		expect(labels(story('rejected'), member)).toEqual(['Restart', 'Move', ...COPIES])
		expect(labels(story('accepted'), member)).toEqual(COPIES)
		expect(labels(story('closed'), member)).toEqual(COPIES)
	})

	it('estimates before it starts, on the scale of the project', () => {
		expect(labels(story('unscheduled', null), member)).toEqual([
			'Estimate 0',
			'Estimate 1',
			'Estimate 2',
			'To backlog',
			'Move',
			...COPIES,
		])
		expect(labels(story('unscheduled', null, 'bug'), member)[0]).toBe('Start')
		expect(labels(story('unscheduled', null, 'bug'), { ...member, estimateBugsAndChores: true })[0]).toBe('Estimate 0')
	})

	it('leave out the buttons a card hides while it asks why', () => {
		expect(labels(story('delivered'), { ...member, isRejecting: true })).toEqual(['Move', ...COPIES])
	})

	it('are only the ones that change nothing for a viewer', () => {
		for (const state of ['unscheduled', 'started', 'delivered'] as const) {
			expect(labels(story(state, null), { ...member, readOnly: true })).toEqual(COPIES)
		}
	})

	it('leave out moving where a list has no order, and everything before a story is saved', () => {
		expect(labels(story('started'), { ...member, canMove: false })).toEqual(['Finish', ...COPIES])
		expect(labels({ ...story('unscheduled'), number: 0 }, member)).toEqual([])
	})
})

describe('startsWords', () => {
	it('takes the start of any word, and needs all that is typed', () => {
		expect(startsWords('Finish', 'fin')).toBe(true)
		expect(startsWords('To backlog', 'BACK')).toBe(true)
		expect(startsWords('Copy link', 'link co')).toBe(true)
		expect(startsWords('Finish', 'nish')).toBe(false)
		expect(startsWords('Copy link', 'copy card')).toBe(false)
	})
})

describe('the words beside a story', () => {
	it('say its list, and its state when that is not plain', () => {
		const current = new Set([1])
		expect(placeOf({ number: 1, state: 'delivered' }, current)).toBe('Current, delivered')
		expect(placeOf({ number: 1, state: 'unstarted' }, current)).toBe('Current')
		expect(placeOf({ number: 2, state: 'unstarted' }, current)).toBe('Backlog')
		expect(placeOf({ number: 2, state: 'unscheduled' }, current)).toBe('Icebox')
		expect(placeOf({ number: 2, state: 'accepted' }, current)).toBe('Done')
		expect(placeOf({ number: 2, state: 'closed' }, current)).toBe('Closed')
	})

	it('name every word that was swapped', () => {
		const swaps = [
			{ typed: 'bloker', searched: 'blocker' },
			{ typed: 'keybord', searched: 'keyboard' },
		]
		expect(guessed(swaps)).toEqual({ typed: 'bloker, keybord', searched: 'blocker, keyboard' })
	})

	it('count', () => {
		expect(countOf(1)).toBe('1 story')
		expect(countOf(1200)).toBe('1,200 stories')
		expect(countOf(2, 'accepted')).toBe('2 accepted stories')
	})
})
