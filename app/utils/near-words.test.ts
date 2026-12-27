import { describe, expect, it } from 'vitest'
import { areForms, editsBetween, looseTerms, nearSwaps, swapTerms } from './near-words'
import { parseSearch } from './search-query'

const loose = (query: string) => looseTerms(parseSearch(query)).map(term => term.text)
/** The search tried instead when no story has any of its words, or null. */
const instead = (query: string, ...titles: string[]) => {
	const parsed = parseSearch(query)
	const terms = looseTerms(parsed)
	const swaps = nearSwaps([...new Set(terms.map(term => term.text))], titles)
	return swaps.length === 0 ? null : swapTerms(parsed, terms, swaps)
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
})

describe('forms of a word', () => {
	it.each([
		['block', 'blocks', 'blocked', 'blocking'],
		['cache', 'caches', 'cached', 'caching'],
		['stopped', 'stops', 'stopping'],
		['bill', 'bills', 'billed', 'billing'],
		['story', 'stories'],
		['retry', 'retries', 'retried', 'retrying'],
		['class', 'classes'],
		['status', 'statuses'],
		['process', 'processes', 'processing'],
		['price', 'prices', 'pricing'],
		['setting', 'settings'],
		['note', 'notes'],
	])('%s', (...forms) => {
		for (const a of forms) for (const b of forms) expect(areForms(a, b), `${a} ${b}`).toBe(true)
	})

	it.each([
		['news', 'new'],
		['theme', 'them'],
		['settings', 'set'],
		['notes', 'not'],
		['note', 'not'],
		['string', 'str'],
		['need', 'needle'],
		['staring', 'star'],
		['hoping', 'hops'],
		['status', 'state'],
		['less', 'lesser'],
		['speed', 'spee'],
	])('%s and %s are not one', (a, b) => {
		expect(areForms(a, b)).toBe(false)
		expect(areForms(b, a)).toBe(false)
	})
})

it.each<[string, string, number]>([
	['bloker', 'blocker', 1],
	['bloker', 'blocked', 2],
	// Two letters the wrong way round are one slip
	['recieve', 'receive', 1],
	['same', 'same', 0],
])('%s to %s is %d edits', (a, b, edits) => {
	expect(editsBetween(a, b)).toBe(edits)
	expect(editsBetween(b, a)).toBe(edits)
})

describe('what is searched instead', () => {
	it.each<[string, string[], string | null]>([
		// A letter missing, extra, doubled or swapped
		['bloker', ['A blocker'], 'blocker'],
		['keybord', ['Keyboard shortcuts'], 'keyboard'],
		['keyboardd', ['Keyboard shortcuts'], 'keyboard'],
		['blcoked', ['Blocked'], 'blocked'],
		['lable', ['Label colours'], 'label'],
		// Two slips, or a changed letter, only in a long word
		['notificatoins', ['Notifications'], 'notifications'],
		['acomodation', ['Accommodation'], 'accommodation'],
		['notifcatoin', ['Notification'], 'notification'],
		['cofnigurtaion', ['Configuration'], 'configuration'],
		['definately', ['Definitely later'], 'definitely'],
		// Another form
		['blocking', ['Two stories are blocked'], 'blocked'],
		['pricing', ['Prices in euros'], 'prices'],
		// The nearest, not the commonest
		['blocks', ['Blocked', 'Blocked again', 'Block a user'], 'block'],
		['notes', ['Not now', 'Not this', 'Note the total'], 'note'],
		// Accents are often left out
		['naive', ['A naïve plan'], 'naïve'],
		['платеж', ['Платёж картой'], 'платёж'],
		['платжеи', ['Платежи картой'], 'платежи'],
	])('%s in %j: %s', (query, titles, searched) => expect(instead(query, ...titles)).toBe(searched))

	it.each([
		['news', 'New logo'],
		['theme', 'Tell them'],
		['settings', 'Set a price'],
		['notes', 'Not now'],
		['invite', 'Invoice list'],
		['mobile', 'Module list'],
		['login', 'Logic error'],
		['session', 'Season ticket'],
		['price', 'Prize draw'],
		['form', 'From the bank'],
		['card', 'Cart page'],
		['import', 'Export everything'],
		['order', 'Border colour'],
		['production', 'Protection from bots'],
		['conversion', 'Conversation view'],
		['transaction', 'Translation of emails'],
		['reversed', 'Reserved seats'],
		['bloker', 'Broken link'],
		// Too far for a word this short
		['bloker', 'Blocked by the bank'],
		// A code name, or a number
		['roundd', 'Fix round_tax'],
		['taxess', 'taxes2'],
	])('nothing for %s in "%s"', (query, title) => expect(instead(query, title)).toBeNull())

	it('needs one title with something near every word', () => {
		expect(instead('bloker invocies', 'Blocker', 'Invoices')).toBeNull()
		expect(instead('bloker invocies', 'Blocker', 'Invoices with a blocker')).toBe('blocker invoices')
	})

	it('swaps a word where it is needed, and never where it is excluded, quoted or one of several', () => {
		const titles = ['Blocker', 'Payments']
		expect(instead('  bloker   -"bloker" label:bloker  includedone:true', ...titles)).toBe(
			'blocker   -"bloker" label:bloker  includedone:true',
		)
		expect(instead('paymnets -(refund paymnets)', ...titles)).toBe('payments -(refund paymnets)')
		expect(instead('paymnets (paymnets OR refund)', ...titles)).toBe('payments (paymnets OR refund)')
		expect(instead('(*bloker* state:started) bloker', ...titles)).toBe('(blocker state:started) blocker')
	})

	it('is the same in whatever order the titles come', () => {
		const titles = ['Blocks', 'Blocked', 'Block', 'Blocks again', 'Blocker']
		const first = instead('blocking', ...titles)
		for (let i = 1; i < titles.length; i++) expect(instead('blocking', ...titles.slice(i), ...titles.slice(0, i))).toBe(first)
	})
})
