import type { SearchQuery, TextTerm } from './search-query'

/** A word no story has, and the word from a title that was searched for instead. */
export interface Replaced {
	typed: string
	searched: string
}

const SHORTEST = 4
// Shorter than this, one letter usually makes another word: form and from
const SHORTEST_MISSPELT = 5
// Shorter than this, so do two letters, or one changed: invite and invoice, price and prize
const LONG = 8

// No spaces between words, so what a title splits into aren't words
const UNSPACED =
	/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}]/u
// A digit or _ makes it a number, a version or a code name
const PLAIN_WORD = /^\p{L}[\p{L}\p{M}]*$/u
// roundTax, but not GITHUB or Stripe
const CAMEL_CASE = /\p{Ll}\p{Lu}/u

const lengthOf = (word: string) => [...word].length

/** The words of a search that may be swapped: typed bare, and needed by the whole of it. Never in a phrase, keyword, exclusion or OR. */
export function looseTerms({ root, places }: SearchQuery): TextTerm[] {
	const nodes = root?.kind === 'and' ? root.nodes : root ? [root] : []
	return nodes.flatMap(node =>
		node.kind === 'text' &&
		places.has(node) &&
		PLAIN_WORD.test(node.text) &&
		!CAMEL_CASE.test(node.text) &&
		!UNSPACED.test(node.text) &&
		lengthOf(node.text) >= SHORTEST
			? [node]
			: [],
	)
}

/** Tells the titles that have all these words by themselves, not only inside others: "date" and not "update". */
export function wholeWords(words: readonly string[]): (title: string) => boolean {
	const patterns = words.map(word => new RegExp(`(?<![\\p{L}\\p{M}\\p{N}_])${word}(?![\\p{L}\\p{M}\\p{N}_])`, 'u'))
	return title => {
		const text = title.normalize('NFC').toLowerCase()
		return patterns.every(pattern => pattern.test(text))
	}
}

/** What a near word starts with too, so the database can leave out most titles. */
export const firstLetters = (word: string): string => [...word].slice(0, 2).join('')

/** The words this one may be a form of, itself included: "blocked" of "block". Four letters or more, or "news" would be a form of "new". */
function basesOf(word: string): string[] {
	if (!/^[a-z]+$/.test(word)) return [word]
	const bases = [word]
	if (/ie[sd]$/.test(word)) bases.push(`${word.slice(0, -3)}y`)
	if (/[^siu]s$/.test(word)) bases.push(word.slice(0, -1))
	if (/(?:[sxzo]|ch|sh)es$/.test(word)) bases.push(word.slice(0, -2))
	const stem = /^(.+)(?:(?<!e)ed|ing)$/.exec(word)?.[1]
	if (stem) {
		// "staring" is from "stare": "star" would double its r
		const isShort = /^[^aeiou]*[aeiou][^aeiouwxy]$/.test(stem)
		bases.push(`${stem}e`)
		if (!isShort) bases.push(stem)
		if (/([^aeiou])\1$/.test(stem)) bases.push(stem.slice(0, -1))
	}
	return bases.filter(base => base.length >= SHORTEST)
}

/** Whether both are the same word with another ending: blocks, blocked and blocking. */
export function areForms(a: string, b: string): boolean {
	const bases = basesOf(a)
	return basesOf(b).some(base => bases.includes(base))
}

/** Without accents, which many people leave out. */
const plain = (word: string) =>
	word
		.normalize('NFD')
		.replace(/[\u0300-\u036f]/g, '')
		.normalize('NFC')

/** Letters added, dropped, changed or swapped with the next to get from one to the other; `change` is what changing one counts as. */
export function editsBetween(a: string, b: string, change = 1): number {
	const [from, to] = [[...a], [...b]]
	let before: number[] = []
	let last = [0, ...to.map((_, i) => i + 1)]
	for (let i = 1; i <= from.length; i++) {
		const row = [i]
		for (let j = 1; j <= to.length; j++) {
			const isSame = from[i - 1] === to[j - 1]
			let edits = Math.min(last[j] + 1, row[j - 1] + 1, last[j - 1] + (isSame ? 0 : change))
			if (i > 1 && j > 1 && from[i - 1] === to[j - 2] && from[i - 2] === to[j - 1]) edits = Math.min(edits, before[j - 2] + 1)
			row.push(edits)
		}
		before = last
		last = row
	}
	return last[to.length]
}

const sameLetters = (a: string, b: string) => [...a].sort().join('') === [...b].sort().join('')

const undoubled = (word: string) => word.replace(/(.)\1+/gu, '$1')

/** How many slips make one the other; null when it is likelier another word. */
function slipsBetween(a: string, b: string): number | null {
	const [shorter, longer] = [lengthOf(a), lengthOf(b)].sort((x, y) => x - y)
	if (shorter < SHORTEST_MISSPELT || longer - shorter > 2) return null
	const edits = editsBetween(a, b)
	const isSameLetters = sameLetters(a, b)
	// In a shorter word a letter may be missing, extra or swapped with the next, not changed
	if (edits < 2) return shorter < LONG && shorter === longer && !isSameLetters ? null : edits
	if (edits > 2 || shorter < LONG || editsBetween(a, b, 3) > 2) return null
	// Two slips with none changed: one of them a swap, or both a doubled letter. Any other two letters make "conversion" "conversation"
	return longer - shorter === 1 || isSameLetters || undoubled(a) === undoubled(b) ? edits : null
}

/** How near a title's word is to the typed one, lower is nearer: accents, then another form, then a slip. Null when it isn't. */
export function nearness(typed: string, word: string): number | null {
	if (firstLetters(typed) !== firstLetters(word) || lengthOf(word) < SHORTEST) return null
	// Too far for any ending or slip, before anything is compared
	if (Math.abs(typed.length - word.length) > 4) return null
	const [a, b] = [plain(typed), plain(word)]
	if (a === b) return 0
	if (areForms(typed, word)) return 10 + editsBetween(typed, word)
	const slips = slipsBetween(a, b)
	return slips === null ? null : 100 + slips
}

/** Swaps for these words from the one title that has something near each; empty when none does. */
export function nearSwaps(typed: readonly string[], titles: readonly string[]): Replaced[] {
	const wanted = typed.map(word => {
		const lower = word.toLowerCase()
		return {
			typed: word,
			lower,
			// Only words with the same first letters, so most of a title is never compared
			inTitle: new RegExp(`(?<![\\p{L}\\p{M}\\p{N}_])${firstLetters(lower)}[\\p{L}\\p{M}\\p{N}_]*`, 'gu'),
			seen: new Map<string, number | null>(),
		}
	})
	let best: { swaps: Replaced[]; far: number; key: string } | null = null
	for (const title of titles) {
		const text = title.normalize('NFC').toLowerCase()
		const swaps: Replaced[] = []
		let far = 0
		for (const { typed, lower, inTitle, seen } of wanted) {
			let nearest: { word: string; far: number } | null = null
			for (const word of text.match(inTitle) ?? []) {
				let away = seen.get(word)
				if (away === undefined) {
					away = PLAIN_WORD.test(word) && !UNSPACED.test(word) ? nearness(lower, word) : null
					seen.set(word, away)
				}
				if (away === null) continue
				if (nearest === null || away < nearest.far || (away === nearest.far && word < nearest.word)) nearest = { word, far: away }
			}
			if (nearest === null) break
			swaps.push({ typed, searched: nearest.word })
			far += nearest.far
		}
		if (swaps.length < wanted.length) continue
		const key = swaps.map(swap => swap.searched).join(' ')
		if (best === null || far < best.far || (far === best.far && key < best.key)) best = { swaps, far, key }
	}
	return best?.swaps ?? []
}

/** The search as typed, with other words where these terms stand. */
export function swapTerms({ text, places }: SearchQuery, terms: readonly TextTerm[], swaps: readonly Replaced[]): string {
	const to = new Map(swaps.map(({ typed, searched }) => [typed, searched]))
	const spots = terms.flatMap(term => {
		const [place, searched] = [places.get(term), to.get(term.text)]
		return place && searched !== undefined ? [{ ...place, searched }] : []
	})
	// From the end, so the places before stay right
	return spots
		.sort((a, b) => b.from - a.from)
		.reduce((whole, { from, to, searched }) => whole.slice(0, from) + searched + whole.slice(to), text)
}
