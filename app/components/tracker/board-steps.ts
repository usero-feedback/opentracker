import { isPlainKey, keyOf, type KeyPress } from '~/hooks/use-keyboard-shortcut'

export type Step = 'up' | 'down' | 'left' | 'right'

const ARROWS: Record<string, Step | undefined> = {
	arrowup: 'up',
	arrowdown: 'down',
	arrowleft: 'left',
	arrowright: 'right',
}

/** Where a key goes. Arrows only from a story, as elsewhere they scroll; held down, a key keeps going. */
export function stepOf(e: KeyPress, { onStory, singleKeys }: { onStory: boolean; singleKeys: boolean }): Step | null {
	if (e.shiftKey || !isPlainKey(e)) return null
	const key = keyOf(e)
	if (singleKeys && key === 'j') return 'down'
	if (singleKeys && key === 'k') return 'up'
	return onStory ? (ARROWS[key] ?? null) : null
}

/** The button a key presses, by its data-key. A held key counts once, and only a digit may need Shift to type. */
export function buttonKeyOf(e: KeyPress): string | null {
	if (e.repeat || !isPlainKey(e)) return null
	const key = keyOf(e)
	if (/^\d$/.test(key)) return key
	if (e.shiftKey) return key === 'a' ? 'Shift+a' : null
	return ['s', 'f', 'd', 'r', 'p'].includes(key) ? key : null
}

/** Something to stop at: a story, or the button that shows more of them. */
export interface Stop {
	/** null for that button */
	id: string | null
	top: number
}

/** The stop a step leads to. Up passes over a "Show more", as what it hides comes after it. */
export function stepFrom(lanes: readonly (readonly Stop[])[], from: string, step: Step): Stop | null {
	const lane = lanes.findIndex(stops => stops.some(s => s.id === from))
	if (lane === -1) return null
	const at = lanes[lane].findIndex(s => s.id === from)
	if (step === 'down') return lanes[lane][at + 1] ?? null
	if (step === 'up')
		return (
			lanes[lane]
				.slice(0, at)
				.reverse()
				.find(s => s.id !== null) ?? null
		)
	const beyond = step === 'left' ? lanes.slice(0, lane).reverse() : lanes.slice(lane + 1)
	const stories = beyond.map(stops => stops.filter(s => s.id !== null)).find(stops => stops.length > 0)
	const { top } = lanes[lane][at]
	return stories?.reduce((best, s) => (Math.abs(s.top - top) < Math.abs(best.top - top) ? s : best)) ?? null
}

/** The nearest story still there after this one, or before it when none is. Going up, the other way round. */
export function neighbour(
	before: readonly string[],
	gone: string,
	isThere: (id: string) => boolean,
	step: Step = 'down',
): string | null {
	const at = before.indexOf(gone)
	if (at === -1) return null
	const after = before.slice(at + 1).find(isThere)
	const above = before.slice(0, at).reverse().find(isThere)
	return (step === 'up' ? (above ?? after) : (after ?? above)) ?? null
}

/** Whether a story left its place: another list, or others above it now. */
export function hasMoved(before: readonly string[], now: readonly string[], id: string): boolean {
	const above = before.slice(0, before.indexOf(id))
	const nowAbove = now.slice(0, Math.max(0, now.indexOf(id)))
	return !now.includes(id) || above.length !== nowAbove.length || above.some((other, i) => other !== nowAbove[i])
}
