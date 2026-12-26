import { cleanSearch, withoutStars, type SearchNode } from './search-query'

/** A word that found nothing, and the word from a title that was searched for instead. */
export interface Replaced {
	typed: string
	searched: string
}

export interface TitleRead {
	title: string
	/** The rest of the search allows this story, so a word from its title will find it */
	fits: boolean
}

// More than a title someone pasted; each one is compared with every title
const MAX_WORDS = 8
// Per word, the closest first
const MAX_CHOICES = 8
const SHORTEST_TYPED = 4
const SHORTEST_IN_TITLE = 3

// No spaces between words, so what a title splits into aren't words
const UNSPACED =
	/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}]/u
// A digit or _ makes it a number, a version or a code name
const PLAIN_WORD = /^\p{L}[\p{L}\p{M}]*$/u
const TITLE_WORDS = /[\p{L}\p{M}\p{N}_]+/gu
// roundTax, but not GITHUB or Stripe
const CAMEL_CASE = /\p{Ll}\p{Lu}/u

const lengthOf = (word: string) => [...word].length

/** The words of a search that may be swapped: typed bare, and needed by the whole of it. Never a phrase, keyword, exclusion, OR, number or code name. */
export function looseWords(root: SearchNode | null): string[] {
	const nodes = root?.kind === 'and' ? root.nodes : root ? [root] : []
	const words = nodes.flatMap(node =>
		node.kind === 'text' &&
		node.in === 'anywhere' &&
		!node.quoted &&
		PLAIN_WORD.test(node.text) &&
		!CAMEL_CASE.test(node.text) &&
		!UNSPACED.test(node.text) &&
		lengthOf(node.text) >= SHORTEST_TYPED
			? [node.text]
			: [],
	)
	const unique = [...new Set(words)]
	return unique.length > MAX_WORDS ? [] : unique
}

/** What English forms of a word share: block, blocks, blocked and blocking are one. Not a word itself, only for comparing. */
export function wordRoot(word: string): string {
	if (!/^[a-z]+$/.test(word)) return word
	let root = word
	const drop = (ending: RegExp, put = '') => {
		const left = root.replace(ending, put)
		// "string" and "red" have no ending to drop
		if (left !== root && left.length >= 3 && /[aeiouy]/.test(left)) root = left
	}
	if (/ie[sd]$/.test(root)) drop(/ie[sd]$/, 'y')
	else {
		if (!/(?:ss|us|is)$/.test(root)) drop(/s$/)
		if (!/eed$/.test(root)) drop(/(?:ing|ed)$/)
	}
	drop(/e$/)
	drop(/([^aeiou])\1$/, '$1')
	return root.replace(/y$/, 'i')
}

/** Without accents, which many people leave out. */
const plain = (word: string) =>
	word
		.normalize('NFD')
		.replace(/[\u0300-\u036f]/g, '')
		.normalize('NFC')

/** Letters added, dropped, changed or swapped with the next to get from one to the other; more than `most` is Infinity. */
export function editsBetween(a: string, b: string, most: number): number {
	const [from, to] = [[...a], [...b]]
	if (Math.abs(from.length - to.length) > most) return Infinity
	let before: number[] = []
	let last = to.map((_, i) => i + 1)
	last.unshift(0)
	for (let i = 1; i <= from.length; i++) {
		const row = [i]
		for (let j = 1; j <= to.length; j++) {
			const isSame = from[i - 1] === to[j - 1]
			let edits = Math.min(last[j] + 1, row[j - 1] + 1, last[j - 1] + (isSame ? 0 : 1))
			if (i > 1 && j > 1 && from[i - 1] === to[j - 2] && from[i - 2] === to[j - 1]) edits = Math.min(edits, before[j - 2] + 1)
			row.push(edits)
		}
		if (Math.min(...row) > most) return Infinity
		before = last
		last = row
	}
	const edits = last[to.length]
	return edits > most ? Infinity : edits
}

/** How far a title's word is from the typed one as a misspelling; Infinity when it is likelier another word. */
function misspelt(typed: string, word: string): number {
	const shorter = Math.min(lengthOf(typed), lengthOf(word))
	if (shorter < 4) return Infinity
	// Four letters are mostly one letter from some other word, so only two swapped ones count: "fomr"
	if (shorter === 4)
		return lengthOf(typed) === lengthOf(word) && [...typed].sort().join() === [...word].sort().join()
			? editsBetween(typed, word, 1)
			: Infinity
	if (shorter === 5) return editsBetween(typed, word, 1)
	const edits = editsBetween(typed, word, 2)
	// Two edits at the start make another word: import and export
	return edits === 2 && [...typed].slice(0, 2).join('') !== [...word].slice(0, 2).join('') ? Infinity : edits
}

function sharedStart(a: string, b: string): number {
	let at = 0
	while (at < a.length && a[at] === b[at]) at++
	return at
}

/** The words of these titles that could stand in for a typed one, best first: another form of it, then the nearest spelling. */
function choicesFor(typed: string, words: ReadonlySet<string>, titles: readonly string[]): string[] {
	const wanted = typed.toLowerCase()
	const [root, bare] = [wordRoot(wanted), plain(wanted)]
	// A word some title has is no misspelling, only missing from the stories that fit the rest
	const isKnown = titles.some(title => title.includes(wanted))
	const near = [...words].flatMap(word => {
		// Holding the typed word, it would have been found by it
		if (word.includes(wanted)) return []
		if (wordRoot(word) === root || plain(word) === bare) return [{ word, edits: 0 }]
		const edits = isKnown ? Infinity : misspelt(bare, plain(word))
		return edits === Infinity ? [] : [{ word, edits }]
	})
	const closest = near
		.map(choice => ({ ...choice, start: choice.edits === 0 ? 0 : sharedStart(wanted, choice.word) }))
		.sort((a, b) => a.edits - b.edits || b.start - a.start || a.word.length - b.word.length || (a.word < b.word ? -1 : 1))
		.slice(0, MAX_CHOICES)
		// As the search will count them: "block" is in "blocked" too
		.map(choice => ({ ...choice, stories: titles.filter(title => title.includes(choice.word)).length }))
	return closest.sort((a, b) => a.edits - b.edits || b.start - a.start || b.stories - a.stories).map(({ word }) => word)
}

/** The words to swap in a search that found nothing; empty when no title comes near. */
export function nearSwaps(typed: readonly string[], read: readonly TitleRead[]): Replaced[] {
	const titles = read.map(({ title, fits }) => ({ title: title.normalize('NFC').toLowerCase(), fits }))
	const fitting = titles.flatMap(({ title, fits }) => (fits ? [title] : []))
	const everyTitle = titles.map(({ title }) => title)
	const words = new Set(
		fitting.flatMap(title =>
			(title.match(TITLE_WORDS) ?? []).filter(
				word => PLAIN_WORD.test(word) && !UNSPACED.test(word) && lengthOf(word) >= SHORTEST_IN_TITLE,
			),
		),
	)
	const wanted = typed.map(word => ({ typed: word, lower: word.toLowerCase(), choices: choicesFor(word, words, everyTitle) }))

	// The title that has every word, or one near it, with the fewest and nearest swaps
	let best: { swaps: Replaced[]; cost: number; key: string } | null = null
	for (const title of fitting) {
		const swaps: Replaced[] = []
		let cost = 0
		const hasAll = wanted.every(word => {
			if (title.includes(word.lower)) return true
			const at = word.choices.findIndex(choice => title.includes(choice))
			if (at === -1) return false
			swaps.push({ typed: word.typed, searched: word.choices[at] })
			cost += 100 + at
			return true
		})
		if (!hasAll || swaps.length === 0) continue
		const key = swaps.map(swap => swap.searched).join(' ')
		if (best === null || cost < best.cost || (cost === best.cost && key < best.key)) best = { swaps, cost, key }
	}
	if (best) return best.swaps

	// Some words may be in descriptions or comments, so swap only those no title has
	return wanted.flatMap(({ typed, lower, choices }) =>
		choices.length > 0 && !everyTitle.some(title => title.includes(lower)) ? [{ typed, searched: choices[0] }] : [],
	)
}

/** The search with those words swapped, wherever they stand by themselves, and everything else as it was typed. */
export function swapWords(input: string, swaps: readonly Replaced[]): string {
	const to = new Map(swaps.map(({ typed, searched }) => [typed, searched]))
	return cleanSearch(input).replace(/"[^"]*(?:"|$)|[^\s()"]+/g, piece => to.get(withoutStars(piece)) ?? piece)
}
