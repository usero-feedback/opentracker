import { describe, expect, it } from 'vitest'
import { amongClosed, isSearch, parseSearch, SEARCH_MAX, searchTerms, type SearchNode } from './search-query'

/** A query's tree in one line: and(...), or(...), !term. */
function show(node: SearchNode | null): string {
	if (node === null) return 'nothing'
	switch (node.kind) {
		case 'and':
		case 'or':
			return `${node.kind}(${node.nodes.map(show).join(' ')})`
		case 'not':
			return `!${show(node.node)}`
		case 'text':
			return `${node.in === 'title' ? 'title' : ''}[${node.text}]`
		case 'state':
			return `state=${node.states.join(',')}`
		case 'type':
			return `type=${node.types.join(',')}`
		case 'id':
			return `id=${node.ids.join(',')}`
		case 'has':
			return `has=${node.what}`
		default:
			return `${node.kind}=[${node.value}]`
	}
}

const read = (query: string) => show(parseSearch(query).root)

describe('words and phrases', () => {
	it.each([
		['billing', '[billing]'],
		['card  payments', 'and([card] [payments])'],
		['"card payments" fix', 'and([card payments] [fix])'],
		['“card payments”', '[card payments]'],
		['-stripe card', 'and(![stripe] [card])'],
		['-"card payments"', '![card payments]'],
		// Pivotal's stars; a word already matches inside others
		['*234* need*', 'and([234] [need])'],
		['请求 платёж', 'and([请求] [платёж])'],
	])('%s', (query, tree) => expect(read(query)).toBe(tree))
})

describe('closed stories', () => {
	it('count only when a search names their state', () => {
		const asks = (query: string) => {
			const { includeDone, includeClosed } = parseSearch(query)
			return { includeDone, includeClosed }
		}
		expect(asks('state:closed')).toEqual({ includeDone: false, includeClosed: true })
		expect(asks('state:accepted,Closed')).toEqual({ includeDone: true, includeClosed: true })
		expect(asks('includedone:true')).toEqual({ includeDone: true, includeClosed: false })
		expect(asks('-state:closed')).toEqual({ includeDone: false, includeClosed: false })
	})

	it.each([
		['card', 'and([card] state=closed)'],
		['card OR cash', 'and(or([card] [cash]) state=closed)'],
		['"past due', 'and([past due] state=closed)'],
		['“past due', 'and([past due] state=closed)'],
	])('%s, among closed ones', (query, tree) => expect(read(amongClosed(query))).toBe(tree))
})

describe('keywords, in every spelling Pivotal had', () => {
	it.each([
		['label:billing', 'label=[billing]'],
		['label:"rebel scum"', 'label=[rebel scum]'],
		['label:needs_*', 'label=[needs_]'],
		['epic:"tractor beams"', 'epic=[tractor beams]'],
		['name:"Exhaust shields"', 'title[Exhaust shields]'],
		['state:unstarted', 'state=unstarted'],
		['state:started,Finished', 'state=started,finished'],
		['state:planned,started', 'state=unstarted,started'],
		['type:bug,chore', 'type=bug,chore'],
		['owner:OWK', 'owner=[OWK]'],
		['owned_by:"Obi Wan"', 'owner=[Obi Wan]'],
		['requester:DD', 'requester=[DD]'],
		['requested_by:DD', 'requester=[DD]'],
		['MyWork:ZW', 'mywork=[ZW]'],
		['mywork:', 'mywork=[]'],
		['id:1,2,#187000109', 'id=1,2,187000109'],
		['is:blocked', 'has=blocker'],
		['has:blockers', 'has=blocker'],
		['no:blocked', '!has=blocker'],
		['no:labels', '!has=label'],
		['-has:label', '!has=label'],
		['has:epics', 'has=epic'],
		['no:owner', '!has=owner'],
		['has:comments', 'has=comment'],
		['label:""', '!has=label'],
		['epics:""', '!has=epic'],
		['owned_by:""', '!has=owner'],
		['-label:"ignore me"', '!label=[ignore me]'],
		['label:billing state:started', 'and(label=[billing] state=started)'],
	])('%s', (query, tree) => expect(read(query)).toBe(tree))

	it.each([
		['sprint:4', '[sprint:4]'],
		['https://example.com/a', '[https://example.com/a]'],
		['is:following', '[is:following]'],
		['state:nearly', '[state:nearly]'],
		['type:bug,epic', '[type:bug,epic]'],
		['id:abc', '[id:abc]'],
		['foo:"bar baz"', '[foo:"bar baz"]'],
		// Names every object has
		['constructor:x', '[constructor:x]'],
		['state:constructor', '[state:constructor]'],
		['has:toString', '[has:toString]'],
	])('%s is not one, so it is text', (query, tree) => expect(read(query)).toBe(tree))

	it('waits for a value still being typed', () => {
		for (const query of ['label:', 'state:', 'id:', 'owner: ', 'label:"']) {
			expect(read(`card ${query}`), query).toMatch(/^(\[card\]|and\(\[card\] !has=label\))$/)
		}
		expect(read('state:started,')).toBe('state=started')
	})
})

describe('AND, OR and parentheses', () => {
	it.each([
		['owner:Rob AND state:finished', 'and(owner=[Rob] state=finished)'],
		['owner:Rob OR owner:Susan', 'or(owner=[Rob] owner=[Susan])'],
		// Pivotal ranked them equally, from the left
		['a OR b c', 'and(or([a] [b]) [c])'],
		['a b OR c', 'or(and([a] [b]) [c])'],
		['(owner:Rob OR owner:Susan) AND -state:accepted', 'and(or(owner=[Rob] owner=[Susan]) !state=accepted)'],
		['((one OR two) AND -three)', 'and(or([one] [two]) ![three])'],
		['-(a OR b)', '!or([a] [b])'],
		['-(-a)', '[a]'],
		['-(-(-(a OR b)))', '!or([a] [b])'],
		['-no:label', 'has=label'],
		// Lower case is a word people search for
		['this or that', 'and([this] [or] [that])'],
		['ORDER ANDROID', 'and([ORDER] [ANDROID])'],
		['f(x) (g(y))', 'and([f(x)] [g(y)])'],
	])('%s', (query, tree) => expect(read(query)).toBe(tree))
})

describe('accepted stories', () => {
	it.each([
		['billing', false],
		['billing includedone:true', true],
		['billing includedone:false', false],
		['-includedone:true billing', false],
		['state:accepted', true],
		['state:started,accepted', true],
		['-state:accepted', false],
		['-(state:accepted OR type:bug)', false],
		['-(-state:accepted)', true],
	])('%s: %s', (query, included) => expect(parseSearch(query).includeDone).toBe(included))

	it('includedone alone is a search for everything', () => {
		expect(parseSearch('includedone:true').root).toBeNull()
		expect(isSearch('includedone:true')).toBe(true)
		expect(read('includedone:maybe')).toBe('[includedone:maybe]')
	})
})

describe('a query that is one id', () => {
	it.each([
		['187000109', '187000109'],
		[' #12 ', '12'],
		['12 fix', null],
		['id:12', null],
		['"12"', null],
		['includedone:true 12', '12'],
	])('%s: %s', (query, id) => expect(parseSearch(query).id).toBe(id))
})

describe('nonsense', () => {
	it.each([
		'',
		' ',
		'-',
		'--',
		'- -',
		'"',
		'""',
		'-""',
		'()',
		'(((',
		')))',
		'-(',
		'%',
		'_',
		'%_%',
		'*',
		'OR',
		'AND OR',
		'label:',
		'\0\n',
	])('%j looks for nothing', query => {
		expect(read(query)).toBe('nothing')
		expect(isSearch(query)).toBe(false)
	})

	it.each([
		['"card payments', '[card payments]'],
		['label:"card pay', 'label=[card pay]'],
		['card -', '[card]'],
		['card -- payments', 'and([card] [payments])'],
		['OR card OR', '[card]'],
		['card OR OR payments', 'or([card] [payments])'],
		['(card (payments', 'and([card] [payments])'],
		['card) payments))', 'and([card)] [payments))])'],
		['(card) )', '[card]'],
		['--force a->b ->', 'and([--force] [a->b] [->])'],
		['100% snake_case', 'and([100%] [snake_case])'],
		['5" pipe', 'and([5"] [pipe])'],
		// A NUL would end SQLite's pattern early, and match everything
		['ab\0cd', 'and([ab] [cd])'],
		// Half an emoji
		['a\ud83d b', 'and([a] [b])'],
		['\udc4d', 'nothing'],
		[`${'x'.repeat(498)}-😀`, `[${'x'.repeat(498)}-]`],
	])('%j', (query, tree) => expect(read(query)).toBe(tree))

	it('cuts a very long query, and nests no deeper than it is written', () => {
		expect(parseSearch('x'.repeat(5000)).root).toEqual({ kind: 'text', text: 'x'.repeat(SEARCH_MAX), in: 'anywhere' })
		expect(searchTerms(parseSearch('a '.repeat(5000)).root)).toHaveLength(SEARCH_MAX / 2)
		expect(read('('.repeat(5000))).toBe('nothing')
		expect(read(`${'('.repeat(200)}a`)).toBe('[a]')
		expect(read(`${'-('.repeat(200)}a`)).toBe('[a]')
		expect(read(`${'-('.repeat(201)}a`)).toBe('![a]')
	})

	it('reads anything without throwing', () => {
		const parts = [
			'-',
			'"',
			'(',
			')',
			' ',
			'OR ',
			'AND ',
			'label:',
			'state:',
			'id:',
			',',
			'%',
			'_',
			'*',
			'#',
			'é',
			'日本',
			'😀',
			'\ud800',
			'a',
			'1',
		]
		let seed = 7
		const pick = () => parts[(seed = (seed * 48271) % 2147483647) % parts.length]
		for (let i = 0; i < 5000; i++) {
			const query = Array.from({ length: 12 }, pick).join('')
			expect(() => parseSearch(query), query).not.toThrow()
		}
	})
})
