import { describe, expect, it } from 'vitest'
import { idInSearch, importedPivotalId } from './pivotal-id'

describe('idInSearch', () => {
	it('reads an id with or without its #, and leaves text alone', () => {
		expect(['187000109', '#187000109', ' #12 '].map(idInSearch)).toEqual(['187000109', '187000109', '12'])
		expect(['', '#', '12 months', '##12', 'v12', '1.2', '-12'].map(idInSearch)).toEqual(Array(7).fill(null))
	})

	it('reads a number as the board writes it, in any case', () => {
		expect(['TR-12', 'tr-12', ' Tr-12 '].map(idInSearch)).toEqual(['12', '12', '12'])
		expect(['TR12', 'TR-', 'TR-12 fix', '#TR-12', 'TR-#12', 'STR-12', 'TR-1x', 'TR--12'].map(idInSearch)).toEqual(
			Array(8).fill(null),
		)
	})
})

describe('importedPivotalId', () => {
	const url = 'https://www.pivotaltracker.com/story/show/187000109'

	it('reads the note every import wrote', () => {
		expect(importedPivotalId(`Body\n\n---\n\n[Pivotal #187000109](${url}), requested by Ana.\n\n**Tasks**\n- [ ] x`)).toBe(
			'187000109',
		)
		expect(importedPivotalId(`---\n\n[Pivotal #187000109](${url}).`)).toBe('187000109')
		expect(importedPivotalId('Body\n\n---\n\nPivotal #187000109.')).toBe('187000109')
	})

	it('takes no id from anything a person wrote, or when it is in doubt', () => {
		for (const text of [
			'',
			'Same as Pivotal #187000109.',
			`See [Pivotal #187000109](${url}).`,
			'Body\n\nPivotal #187000109.',
			'---\n\nPivotal #187000109 was the first try',
			`---\n\n[Pivotal #5](${url}).`,
			'---\n\n[Pivotal #187000109](https://example.com/187000109).',
			'---\n\nPivotal #187000109.\n\n---\n\nPivotal #187000110.',
		])
			expect(importedPivotalId(text), text).toBeNull()
	})

	it('reads one that was exported and imported again', () => {
		expect(importedPivotalId(`Body\n\n---\n\n[Pivotal #187000109](${url}).\n\n---\n\nPivotal #187000109, owned by Sam.`)).toBe(
			'187000109',
		)
	})
})
