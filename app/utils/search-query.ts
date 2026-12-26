import { idInSearch } from './pivotal-id'
import type { StoryState, StoryType } from './tracker-db.server'

/** Longer than anyone types; the rest is dropped. */
export const SEARCH_MAX = 500

export type SearchTerm =
	| { kind: 'text'; text: string; in: 'anywhere' | 'title' }
	| { kind: 'label' | 'epic' | 'owner' | 'requester' | 'mywork'; value: string }
	| { kind: 'state'; states: StoryState[] }
	| { kind: 'type'; types: StoryType[] }
	| { kind: 'id'; ids: string[] }
	| { kind: 'has'; what: Has }

export type SearchNode =
	| SearchTerm
	| { kind: 'and'; nodes: SearchNode[] }
	| { kind: 'or'; nodes: SearchNode[] }
	| { kind: 'not'; node: SearchNode }

export interface SearchQuery {
	/** null when there is nothing to look for, as in a lone "-" */
	root: SearchNode | null
	/** Accepted stories count too: includedone:true or state:accepted */
	includeDone: boolean
	/** Closed stories count too: only state:closed asks for them, since they aren't done */
	includeClosed: boolean
	/** The whole query is one id, as in "#187000109", with or without includedone */
	id: string | null
	/** What was read, with straight quotes and no control characters */
	text: string
	/** Where in it each bare word stands, stars included; a phrase or a keyword's value has no place */
	places: ReadonlyMap<SearchTerm, Place>
}

export type TextTerm = Extract<SearchTerm, { kind: 'text' }>

interface Place {
	from: number
	to: number
}

type Has = 'label' | 'epic' | 'owner' | 'requester' | 'blocker' | 'comment'

// Pivotal's spellings, from its "Advanced search" help page
const KEYWORDS = {
	name: 'name',
	title: 'name',
	label: 'label',
	labels: 'label',
	epic: 'epic',
	epics: 'epic',
	owner: 'owner',
	owned_by: 'owner',
	requester: 'requester',
	requested_by: 'requester',
	mywork: 'mywork',
	state: 'state',
	type: 'type',
	id: 'id',
	is: 'is',
	has: 'has',
	no: 'no',
	includedone: 'includedone',
} as const
type Keyword = (typeof KEYWORDS)[keyof typeof KEYWORDS]

const HAS: Record<string, Has> = {
	label: 'label',
	epic: 'epic',
	owner: 'owner',
	requester: 'requester',
	blocker: 'blocker',
	blocked: 'blocker',
	comment: 'comment',
}

const STATES: Record<string, StoryState> = {
	unscheduled: 'unscheduled',
	unstarted: 'unstarted',
	// Pivotal's name for an unstarted story in a manually planned iteration
	planned: 'unstarted',
	started: 'started',
	finished: 'finished',
	delivered: 'delivered',
	accepted: 'accepted',
	rejected: 'rejected',
	closed: 'closed',
}

const TYPES: Record<string, StoryType> = { feature: 'feature', bug: 'bug', chore: 'chore', release: 'release' }

const lookUp = <T>(table: Record<string, T>, key: string): T | undefined => (Object.hasOwn(table, key) ? table[key] : undefined)

/** "a,b" as values; undefined when any can't be read, or there are none. */
function listOf<T>(value: string, read: (item: string) => T | null | undefined): T[] | undefined {
	const items = value.split(',').filter(item => item !== '')
	const found = items.flatMap(item => read(item) ?? [])
	return items.length > 0 && found.length === items.length ? [...new Set(found)] : undefined
}

const has = (what: Has, wanted: boolean): SearchNode =>
	wanted ? { kind: 'has', what } : { kind: 'not', node: { kind: 'has', what } }

function text(value: string, where: 'anywhere' | 'title' = 'anywhere'): TextTerm | null {
	// % and _ alone would match everything
	return /^[%_\s]*$/.test(value) ? null : { kind: 'text', text: value.trim(), in: where }
}

// Pivotal's * at either end; a word already matches inside others
const withoutStars = (value: string) => value.replace(/^\*+|\*+$/g, '')

class Parser {
	private at = 0
	includeDone = false
	includeClosed = false
	readonly places = new Map<SearchTerm, Place>()

	constructor(private readonly input: string) {}

	/** Up to the end, or this group's ")". AND and OR rank equally and group from the left, as in Pivotal. */
	group(inGroup: boolean, negated: boolean): SearchNode | null {
		let left: SearchNode | null = null
		let operator: 'and' | 'or' = 'and'
		for (;;) {
			this.take(/\s+/y)
			if (this.at >= this.input.length || (inGroup && this.take(/\)/y))) return left
			const word = this.take(/(?:AND|OR)(?=[\s()]|$)/y)
			if (word) {
				operator = word[0] === 'OR' ? 'or' : 'and'
				continue
			}
			const node = this.item(inGroup, negated)
			if (node && left) left = join(operator, left, node)
			else left ??= node
			operator = 'and'
		}
	}

	private item(inGroup: boolean, negated: boolean): SearchNode | null {
		// A lone "-", or a ")" that closes nothing
		if (this.take(/(?:-+|\)+)(?=[\s)]|$)/y)) return null
		// "->" and "--flag" are text
		if (this.take(/-(?=[\p{L}\p{N}"(#@*_%])/uy)) {
			const node = this.unsigned(inGroup, !negated)
			// Twice excluded is wanted, so a run of them adds no depth
			return node?.kind === 'not' ? node.node : node && { kind: 'not', node }
		}
		return this.unsigned(inGroup, negated)
	}

	private unsigned(inGroup: boolean, negated: boolean): SearchNode | null {
		if (this.take(/\(/y)) return this.group(true, negated)
		const quoted = this.quoted()
		if (quoted !== null) return text(quoted)
		const start = this.at
		const name = this.take(/([a-z_]+):/iy)?.[1].toLowerCase()
		if (name === undefined) {
			const word = text(withoutStars(this.word(inGroup)))
			if (word) this.places.set(word, { from: start, to: this.at })
			return word
		}
		const phrase = this.quoted()
		const value = phrase ?? withoutStars(this.word(inGroup))
		const keyword = lookUp<Keyword>(KEYWORDS, name)
		const node = keyword && this.keyword(keyword, value, phrase !== null, negated)
		// Not a keyword, or not a value it takes: look for it as typed
		return node === undefined ? text(this.input.slice(start, this.at)) : node
	}

	/** null adds nothing to the search; undefined isn't a value this keyword takes. */
	private keyword(keyword: Keyword, value: string, quoted: boolean, negated: boolean): SearchNode | null | undefined {
		// Pivotal's label:"" finds stories without one; a bare label: is still being typed
		if (value.trim() === '' && keyword !== 'mywork') {
			const what = quoted ? lookUp(HAS, keyword) : undefined
			return what ? has(what, false) : null
		}
		switch (keyword) {
			case 'name':
				return text(value, 'title')
			case 'label':
			case 'epic':
			case 'owner':
			case 'requester':
			case 'mywork':
				return { kind: keyword, value: value.trim() }
			case 'state': {
				const states = listOf(value, item => lookUp(STATES, item.toLowerCase()))
				if (states?.includes('accepted') && !negated) this.includeDone = true
				if (states?.includes('closed') && !negated) this.includeClosed = true
				return states && { kind: 'state', states }
			}
			case 'type': {
				const types = listOf(value, item => lookUp(TYPES, item.toLowerCase()))
				return types && { kind: 'type', types }
			}
			case 'id': {
				const ids = listOf(value, idInSearch)
				return ids && { kind: 'id', ids }
			}
			case 'is':
				return value.toLowerCase() === 'blocked' ? has('blocker', true) : undefined
			case 'has':
			case 'no': {
				const what = lookUp(HAS, value.toLowerCase().replace(/s$/, ''))
				return what && has(what, keyword === 'has')
			}
			case 'includedone': {
				const included = value.toLowerCase()
				if (included === 'true' && !negated) this.includeDone = true
				return included === 'true' || included === 'false' ? null : undefined
			}
		}
	}

	/** A phrase in quotes; one never closed runs to the end. */
	private quoted(): string | null {
		return this.take(/"([^"]*)(?:"|$)/y)?.[1] ?? null
	}

	/** Up to a space, or a ")" that closes the group rather than one opened in the word. */
	private word(inGroup: boolean): string {
		const start = this.at
		let open = 0
		for (; this.at < this.input.length; this.at++) {
			const char = this.input[this.at]
			if (/\s/.test(char) || (char === ')' && inGroup && open === 0)) break
			if (char === '(') open++
			if (char === ')') open = Math.max(0, open - 1)
		}
		return this.input.slice(start, this.at)
	}

	private take(pattern: RegExp): RegExpExecArray | null {
		pattern.lastIndex = this.at
		const match = pattern.exec(this.input)
		if (match) this.at = pattern.lastIndex
		return match
	}
}

/** A run of the same operator is one flat list, so a long query is not a deep one. */
function join(kind: 'and' | 'or', left: SearchNode, right: SearchNode): SearchNode {
	const nodesOf = (node: SearchNode) => (node.kind === kind ? node.nodes : [node])
	return { kind, nodes: [...nodesOf(left), ...nodesOf(right)] }
}

/** Reads a search in Pivotal Tracker's syntax. Anything it can't read is text to look for, never an error. */
export function parseSearch(input: string): SearchQuery {
	const cleaned = input
		.replace(/\p{Cc}/gu, ' ')
		// Phones type curly quotes
		.replace(/[“”„]/g, '"')
		.normalize('NFC')
		.slice(0, SEARCH_MAX)
		// Half an emoji, as the cut can leave: no database takes it, and a URL turns it into U+FFFD
		.replace(/[\p{Cs}\ufffd]/gu, ' ')
		.trim()
	const parser = new Parser(cleaned)
	const root = parser.group(false, false)
	const alone = cleaned.replace(/(?<!\S)includedone:(?:true|false)(?!\S)/gi, '')
	const { includeDone, includeClosed, places } = parser
	return { root, includeDone, includeClosed, id: idInSearch(alone), text: cleaned, places }
}

/** The same search among closed stories. At the end, where it narrows an OR as a whole; a quote left open would swallow it. */
export function amongClosed(input: string): string {
	const isQuoteOpen = (input.match(/["“”„]/g) ?? []).length % 2 === 1
	return `${input}${isQuoteOpen ? '"' : ''} state:closed`
}

/** Whether there is anything to look for yet. */
export const isSearch = (input: string): boolean => {
	const { root, includeDone } = parseSearch(input)
	return root !== null || includeDone
}

/** Each term with whether it is excluded, however deep. */
export function searchTerms(node: SearchNode | null, negated = false): Array<{ term: SearchTerm; negated: boolean }> {
	if (node === null) return []
	if (node.kind === 'and' || node.kind === 'or') return node.nodes.flatMap(n => searchTerms(n, negated))
	if (node.kind === 'not') return searchTerms(node.node, !negated)
	return [{ term: node, negated }]
}
