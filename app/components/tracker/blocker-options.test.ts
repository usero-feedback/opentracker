import { describe, expect, it } from 'vitest'
import type { StoryBlocker } from '~/utils/blockers'
import { blockerOptions, typedNumber } from './blocker-options'

const story = (number: number, title: string, blockers?: StoryBlocker[]) => ({
	id: `s${number}`,
	number,
	title,
	state: 'started' as const,
	blockers,
})
const me = story(7, 'Launch')
const board = [
	me,
	story(12, 'Sign the contract'),
	story(1, 'Pay the bank'),
	story(3, 'Print 12 posters'),
	story(0, 'Still saving'),
]

const options = (query: string, more: Partial<Parameters<typeof blockerOptions>[0]> = {}) =>
	blockerOptions({ query, stories: board, storyId: me.id, blockers: [], editingNote: false, ...more }).map(o =>
		o.kind === 'note' ? `note: ${o.text}` : `${o.story.number}${o.isPicked ? ' picked' : ''}${o.refusal ? ` ${o.refusal}` : ''}`,
	)

describe('blockerOptions', () => {
	it('lists the other stories in board order until something is typed', () => {
		expect(options('')).toEqual(['12', '1', '3'])
	})

	it('finds a story by any words of its title, and offers the same text as a note last', () => {
		expect(options(' the SIGN ')).toEqual(['12', 'note: the SIGN'])
		expect(options('waiting for keys')).toEqual(['note: waiting for keys'])
	})

	it('finds a story by its number however it is typed, the exact one first, and never takes a number for a note', () => {
		expect(options('1')).toEqual(['1', '12', '3'])
		for (const typed of ['12', '#12', 'TR-12', 'tr-12']) expect(options(typed)[0]).toBe('12')
		expect(options('TR-99')).toEqual([])
		expect(options('#')).toEqual(['12', '1', '3'])
		expect([typedNumber('TR-99'), typedNumber('track')]).toEqual(['99', null])
	})

	it('offers only the note while editing one, whatever it says, and an emptied one to remove it', () => {
		for (const text of ['contract', '12', 'TR-12', '']) expect(options(text, { editingNote: true })).toEqual([`note: ${text}`])
	})

	it('marks the ones picked, and refuses those that wait for this story, through others too', () => {
		const [contract, bank, posters] = [board[1], board[2], board[3]]
		const stories = [me, contract, { ...bank, blockers: [me] }, { ...posters, blockers: [bank] }]
		expect(options('', { stories, blockers: [contract] })).toEqual(['12 picked', '1 waits', '3 waits'])
	})

	it('takes no more at the limit, but still lets one go', () => {
		const blockers = [board[1], ...Array.from({ length: 19 }, (_, i) => story(100 + i, 'x'))]
		expect(options('', { blockers })).toEqual(['12 picked', '1 full', '3 full'])
	})

	it('lists at most 50', () => {
		const stories = Array.from({ length: 300 }, (_, i) => story(i + 1, 'Same'))
		expect(options('', { stories })).toHaveLength(50)
	})

	it('finds a number among 20,000 stories fast enough to type', () => {
		const stories = Array.from({ length: 20_000 }, (_, i) => story(i + 1, `Same ${i % 10}`))
		const start = performance.now()
		expect(options('1', { stories })).toHaveLength(50)
		// Milliseconds here, over a second when each title was looked up in a list
		expect(performance.now() - start).toBeLessThan(500)
	})
})
