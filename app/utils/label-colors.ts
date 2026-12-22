import { mix, parseHex, readableOn, type Rgb, toHex } from './contrast'

/** Readable on the dark board as text and as a tinted chip. */
export const LABEL_COLORS = ['#60a5fa', '#34d399', '#fbbf24', '#f87171', '#a78bfa', '#f472b6', '#2dd4bf', '#fb923c'] as const

export function defaultLabelColor(name: string): string {
	let hash = 0
	for (const ch of name) hash = (hash * 31 + ch.charCodeAt(0)) >>> 0
	return LABEL_COLORS[hash % LABEL_COLORS.length]
}

// No commas: the CSV export joins labels with ", " and the import splits on them, as Pivotal does
export function normaliseLabelName(name: string): string {
	return name.replace(/,/g, ' ').trim().replace(/\s+/g, ' ')
}

export function findLabelByName<T extends { name: string }>(labels: T[], name: string): T | undefined {
	const wanted = normaliseLabelName(name).toLowerCase()
	return labels.find(l => l.name.toLowerCase() === wanted)
}

// The surfaces labels sit on: a card at rest (slate-800), and the lightest one, a picked option or a hovered row (slate-700)
const CARD: Rgb = [27, 38, 58]
const LIGHTEST: Rgb = [49, 65, 88]
const UNKNOWN: Rgb = [148, 163, 184]
// How much of itself a label keeps on a quiet card
const QUIET = 0.75

/**
 * A label's chip in its own colour. The tint is solid, so what's under the card, a hover or a selection can't change how it
 * reads, and the text is lightened only when the colour itself is too faint on it.
 */
export function labelChip(color: string, tint = 0.133, isQuiet = false): { backgroundColor: string; color: string } {
	const rgb = parseHex(color) ?? UNKNOWN
	const background = mix(rgb, CARD, isQuiet ? tint * QUIET : tint)
	const ink = isQuiet ? mix(rgb, background, QUIET) : rgb
	return { backgroundColor: toHex(background), color: toHex(readableOn(ink, background)) }
}

/** A label's colour as text or a mark straight on the board. */
export const labelText = (color: string): string => toHex(readableOn(parseHex(color) ?? UNKNOWN, LIGHTEST))
