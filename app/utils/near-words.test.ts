import { describe, expect, it } from 'vitest'
import { editsBetween, looseWords, nearSwaps, swapWords, wordRoot } from './near-words'
import { parseSearch } from './search-query'

const loose = (query: string) => looseWords(parseSearch(query).root)
const fits = (...titles: string[]) => titles.map(title => ({ title, fits: true }))
/** The search tried instead, or null. */
const instead = (query: string, ...titles: string[]) => {
	const swaps = nearSwaps(loose(query), fits(...titles))
	return swaps.length === 0 ? null : swapWords(query, swaps)
}

describe('words that may be swapped', () => {
	it.each<[string, string[]]>([
		['bloker', ['bloker']],
		['BLOKER keybord', ['BLOKER', 'keybord']],
		['(bloker keybord)', ['bloker', 'keybord']],
		['*bloker*', ['bloker']],
		['bloker label:billing -later', ['bloker']],
		['блокер', ['блокер']],
		// Phrases, keywords, exclusions and either-or are meant as written
		['"bloker"', []],
		['"bloker', []],
		['-bloker', []],
		['-(bloker keybord)', []],
		['-(-bloker OR x)', []],
		['name:bloker', []],
		['label:bloker', []],
		['bloker OR keybord', []],
		['state:startd', []],
		// Too short to tell a slip from another word
		['fxi', []],
		['ui', []],
		// Numbers, versions, code names, ids, addresses
		['1234', []],
		['v2beta', []],
		['round_tax', []],
		['roundTax', []],
		['app/tax.ts', []],
		['@types/node', []],
		['TR-99', []],
		['sign-up', []],
		// Written without spaces
		['請求書発行', []],
		['ใบแจ้งหนี้', []],
		['😀😀😀😀', []],
	])('%s', (query, words) => expect(loose(query)).toEqual(words))

	it('are none in a search longer than a title', () => {
		expect(loose('alpha bravo charlie delta echo foxtrot golf hotel')).toHaveLength(8)
		expect(loose('alpha bravo charlie delta echo foxtrot golf hotel india')).toEqual([])
	})
})

describe('forms of a word', () => {
	it.each([
		['block', 'blocks', 'blocked', 'blocking'],
		['cache', 'caches', 'cached', 'caching'],
		['stop', 'stops', 'stopped', 'stopping'],
		['bill', 'bills', 'billed', 'billing'],
		['story', 'stories'],
		['retry', 'retries', 'retried', 'retrying'],
		['class', 'classes'],
		['status', 'statuses'],
		['process', 'processes', 'processing'],
		['invoice', 'invoices', 'invoicing'],
		['box', 'boxes'],
	])('%s', (...forms) => expect(new Set(forms.map(wordRoot)).size).toBe(1))

	it.each([
		['string', 'str'],
		['need', 'needle'],
		['order', 'ordinal'],
		['status', 'state'],
		['bring', 'bred'],
	])('%s and %s are not one', (a, b) => expect(wordRoot(a)).not.toBe(wordRoot(b)))
})

describe('edits', () => {
	it.each<[string, string, number, number]>([
		['bloker', 'blocker', 2, 1],
		['bloker', 'blocked', 2, 2],
		['keybord', 'keyboard', 2, 1],
		// Two letters the wrong way round are one slip
		['recieve', 'receive', 2, 1],
		['same', 'same', 2, 0],
		['bloker', 'invoice', 2, Infinity],
		['abcd', 'abcdefg', 2, Infinity],
		['blocked', 'bloker', 1, Infinity],
	])('%s to %s', (a, b, most, edits) => {
		expect(editsBetween(a, b, most)).toBe(edits)
		expect(editsBetween(b, a, most)).toBe(edits)
	})
})

describe('what is searched instead', () => {
	it.each<[string, string[], string | null]>([
		['bloker', ['Blocked by the bank'], 'blocked'],
		['keybord', ['Keyboard shortcuts'], 'keyboard'],
		['blocking', ['Two stories are blocked'], 'blocked'],
		['blocks', ['Blocked by the bank', 'Block a user'], 'block'],
		// Another form before a nearer spelling
		['invoicing', ['Invoice list', 'Invoking a hook'], 'invoice'],
		// The nearest, then the one that starts the same
		['bloker', ['Blocked', 'A blocker'], 'blocker'],
		['bloker', ['A broker', 'A blocker'], 'blocker'],
		// The form most stories have
		['caching', ['Cached once', 'Caches', 'Caches again'], 'caches'],
		['blcoked', ['Blocked'], 'blocked'],
		['fomr', ['Sign-up form'], 'form'],
		['ecole', ['École'], 'école'],
		['naive', ['A naïve plan'], 'naïve'],
		['платеж', ['Платёж картой'], 'платёж'],
		['платижи', ['Платежи картой'], 'платежи'],
		// Likelier another word than a slip
		['card', ['Cart page'], null],
		['import', ['Export everything'], null],
		['order', ['Folder'], null],
		['bloker', ['Invoices'], null],
		['bloker', [], null],
		// Not from a code name, or a number
		['roundd', ['Fix round_tax'], null],
		['taxess', ['taxes2'], null],
	])('%s in %j: %s', (query, titles, searched) => expect(instead(query, ...titles)).toBe(searched))

	it('keeps the words that are right, and the rest of the search as typed', () => {
		const titles = ['Blocked invoices', 'Blocker for refunds', 'Invoices']
		expect(instead('bloker invoices', ...titles)).toBe('blocked invoices')
		expect(instead('bloker refunds', ...titles)).toBe('blocker refunds')
		expect(instead('bloker invoces', ...titles)).toBe('blocked invoices')
		expect(instead('  bloker   -"bloker" label:bloker  includedone:true', ...titles)).toBe(
			'blocker   -"bloker" label:bloker  includedone:true',
		)
		expect(instead('(*bloker* state:started)', ...titles)).toBe('(blocker state:started)')
		// Found in no title, so it may be in a description
		expect(instead('bloker stripe', ...titles)).toBe('blocker stripe')
	})

	it('never respells a word some title has', () => {
		// "price" is right; no title has it with "invoice"
		expect(instead('price invoice', 'Prize invoice', 'Price list')).toBeNull()
		expect(instead('price invoice', 'Prices', 'Pricing on the invoice')).toBe('pricing invoice')
	})

	it('takes words only from stories the rest of the search allows, but knows the others’ words', () => {
		const read = [
			{ title: 'Blocker', fits: false },
			{ title: 'Blocked', fits: true },
		]
		expect(nearSwaps(['bloker'], read)).toEqual([{ typed: 'bloker', searched: 'blocked' }])
		expect(nearSwaps(['price'], [{ title: 'Price', fits: false }, ...fits('Prize')])).toEqual([])
	})

	it('is the same in whatever order the titles come', () => {
		const titles = ['Blocker', 'Blocked', 'Broker', 'Blocks', 'Booker', 'Blocked again', 'Bloke']
		const first = instead('bloker', ...titles)
		for (let i = 1; i < titles.length; i++) expect(instead('bloker', ...titles.slice(i), ...titles.slice(0, i))).toBe(first)
	})
})
