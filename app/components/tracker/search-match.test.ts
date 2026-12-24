import { describe, expect, it } from 'vitest'
import { parseSearch } from '~/utils/search-query'
import { foundIn, titleShows } from './search-match'

const where = (search: string, title: string, description = '', ...labels: string[]) =>
	foundIn(parseSearch(search).root, { title, description, labels: labels.map(name => ({ name })) })

describe('foundIn', () => {
	it('says nothing when the title shows the match', () => {
		expect(where('CARD pay', 'Take card payments', 'card')).toBeNull()
		expect(where('"card payments"', 'Take card payments')).toBeNull()
		expect(where('invoice OR card', 'Gift cards')).toBeNull()
	})

	it('names the description, a label or a comment', () => {
		expect(where('receipt card', 'Email the receipt', 'The last digits of the card')).toBe('its description')
		expect(where('checkout', 'Apple Pay', '', 'checkout')).toBe('a label')
		expect(where('checkout card', 'Apple Pay', 'By card', 'checkout')).toBe('its description and a label')
		expect(where('vault', 'Apple Pay', 'By card', 'checkout')).toBe('a comment')
	})

	it('says only that it was elsewhere until the description has loaded', () => {
		const { root } = parseSearch('card')
		expect(foundIn(root, { title: 'Apple Pay', description: null, labels: [{ name: 'card' }] })).toBe('elsewhere')
		expect(foundIn(root, { title: 'Gift cards', description: null, labels: [] })).toBeNull()
	})

	it('says nothing about a search without words, or one an excluded word or a keyword met', () => {
		for (const search of ['label:checkout', 'state:started', '-card', 'label:checkout OR card', '187000109 OR is:blocked'])
			expect(where(search, 'Dark mode')).toBeNull()
	})

	it('reads the words as typed, and does not guess when a % or _ may have matched anything', () => {
		expect(where('a.c', 'abc')).toBe('a comment')
		expect(where('c++', 'Port to C++')).toBeNull()
		expect(where('50%', 'Discounts', 'Up to 50% off')).toBe('its description')
		expect(where('snake_case', 'Use snake case')).toBeNull()
		expect(where('snake_case', 'Rename it')).toBeNull()
	})

	it('knows from the title alone, for a story the board has not loaded', () => {
		expect(titleShows(parseSearch('card').root, 'Gift cards')).toBe(true)
		expect(titleShows(parseSearch('vault').root, 'Gift cards')).toBe(false)
	})
})
