import type { Replaced } from '~/utils/near-words'
import { isSettled, isWorkInProgress } from '~/utils/story-position'
import { getStateButton, stateLook } from './constants'
import { needsEstimate } from './EstimateButtons'
import type { Story, StoryType } from './types'

/** One line of the list under the search box. */
export interface CommandRow {
	id: string
	label: string
	/** After the label, quieter: the story it is about */
	about?: string
	/** At the far end, when there are no keys */
	aside?: string
	keys?: readonly string[]
	isQuiet?: boolean
	story?: { number: number; type: StoryType | null }
	run: () => void
}

export interface CommandSection {
	id: string
	/** What a screen reader calls it */
	name: string
	/** Shown above its rows */
	heading?: string
	rows: CommandRow[]
}

export interface StoryAction {
	id: string
	label: string
	/** The data-key of the button on the card that does it */
	button?: string
	keys?: readonly string[]
}

interface CardRules {
	readOnly: boolean
	pointValues: readonly number[]
	estimateBugsAndChores: boolean
	/** The view keeps its stories in an order of their own */
	canMove: boolean
	/** Its card asks why in place of these buttons */
	isRejecting?: boolean
}

/** What can be done to a story, in the order of its card's buttons: only what this person could press there. */
export function storyActions(story: Pick<Story, 'type' | 'state' | 'points' | 'number'>, rules: CardRules): StoryAction[] {
	const { readOnly, pointValues, estimateBugsAndChores, canMove, isRejecting = false } = rules
	// Not saved yet, so there is nothing to change or link to
	if (story.number === 0) return []
	const buttons: StoryAction[] = []
	if (!readOnly) {
		const next = getStateButton(story)
		if (story.state === 'delivered') {
			if (!isRejecting)
				buttons.push(
					{ id: 'accept', label: 'Accept', button: 'Shift+a', keys: ['Shift', 'a'] },
					{ id: 'reject', label: 'Reject', button: 'r', keys: ['r'] },
				)
		} else if (needsEstimate(story, estimateBugsAndChores)) {
			for (const points of pointValues) {
				buttons.push({ id: `points-${points}`, label: `Estimate ${points}`, button: String(points), keys: [String(points)] })
			}
		} else if (next) {
			buttons.push({ id: next.action, label: next.label, button: next.key, keys: [next.key] })
		}
		if (story.state === 'unscheduled') buttons.push({ id: 'plan', label: 'To backlog', button: 'p', keys: ['p'] })
		if (canMove && !isSettled(story.state)) buttons.push({ id: 'move', label: 'Move', keys: ['Space'] })
	}
	return [
		...buttons,
		{ id: 'copy', label: `Copy TR-${story.number}`, keys: ['command', 'C'] },
		{ id: 'link', label: 'Copy link' },
	]
}

/** Whether each word typed starts a word of the name, in any order. */
export function startsWords(name: string, typed: string): boolean {
	const words = name.toLowerCase().split(/[\s-]+/)
	return typed
		.toLowerCase()
		.trim()
		.split(/\s+/)
		.every(part => words.some(word => word.startsWith(part)))
}

/** Where a story is: its list, and its state when the list doesn't say it. */
export function placeOf({ number, state }: { number: number; state: string }, currentNumbers: ReadonlySet<number>): string {
	if (state === 'accepted') return 'Done'
	if (state === 'closed') return 'Closed'
	if (state === 'unscheduled') return 'Icebox'
	const list = currentNumbers.has(number) ? 'Current' : 'Backlog'
	return isWorkInProgress(state) ? `${list}, ${stateLook(state).label.toLowerCase()}` : list
}

/** Says which words were swapped for others, so what follows is plainly a guess. */
export const guessed = (replaced: readonly Replaced[]): { typed: string; searched: string } => ({
	typed: replaced.map(r => r.typed).join(', '),
	searched: replaced.map(r => r.searched).join(', '),
})

export const countOf = (count: number, kind = ''): string =>
	`${count.toLocaleString('en')} ${kind && `${kind} `}${count === 1 ? 'story' : 'stories'}`
