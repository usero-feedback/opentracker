import { z } from 'zod'
import type { LinkedFields, Story, TrackerLoaderData } from '~/components/tracker/types'
import { jsonToFormData } from '~/utils/deserialise'
import { openStoryAt } from './merge-board'

// What a patched board got wrong, in names of fields and counts of stories. Never what a story says

const LISTS = ['currentStories', 'iceboxStories', 'acceptedStories'] as const

// Every field a card has, or the compiler complains
const STORY_FIELDS = {
	id: true,
	number: true,
	pivotalId: true,
	title: true,
	type: true,
	state: true,
	points: true,
	labels: true,
	commentCount: true,
	priority: true,
	iteration: true,
	position: true,
	deadline: true,
	acceptedAt: true,
	blockedReason: true,
	blockers: true,
	closedBlockers: true,
	startedAt: true,
	startedBy: true,
	startedByPerson: true,
	startedByEmail: true,
	proofUrl: true,
	requestedBy: true,
	requestedByEmail: true,
	requestedById: true,
	owners: true,
	createdAt: true,
	updatedAt: true,
	tasks: true,
} satisfies Record<Exclude<keyof Story, 'comments'>, true>

const BOARD_FIELDS = ['labels', 'stats', 'project', 'people'] as const

const REPORTED = [
	...Object.keys(STORY_FIELDS).map(field => `story.${field}`),
	...BOARD_FIELDS.map(field => `board.${field}`),
	'board.epics',
	'board.order',
	// Of the story open by its link: which one it is and where it is shown, its text, and that there is none
	'board.open',
	'board.openDescription',
	'board.missingStory',
]

const Count = z.number().int().min(0).max(100_000)

export const DriftReport = z.strictObject({
	fields: z.array(z.enum(REPORTED)).max(REPORTED.length),
	/** Stories that differ, those only the patched board has, and those only the fresh one has */
	changed: Count,
	extra: Count,
	missing: Count,
})
export type DriftReport = z.infer<typeof DriftReport>

/** Several times the longest report there can be. */
export const DRIFT_REPORT_MAX_BYTES = 8_000

/** By value, dates too; a field that is missing is the same as one that is undefined. */
function isSame(a: unknown, b: unknown): boolean {
	if (Object.is(a, b)) return true
	if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false
	if (a instanceof Date || b instanceof Date) return a instanceof Date && b instanceof Date && a.getTime() === b.getTime()
	const [mine, theirs] = [new Map(Object.entries(a)), new Map(Object.entries(b))]
	return [...new Set([...mine.keys(), ...theirs.keys()])].every(key => isSame(mine.get(key), theirs.get(key)))
}

/**
 * How a patched board differs from a full load of this address; null when it doesn't, or when the two were never meant to be the
 * same. Epics' progress is known to be old.
 */
export function driftBetween(patched: TrackerLoaderData, fresh: TrackerLoaderData, search: string): DriftReport | null {
	const asOf = ({ lastChange, iteration, access, signedIn, me }: TrackerLoaderData) => [
		lastChange,
		iteration,
		access,
		signedIn,
		me?.userId,
	]
	if (!isSame(asOf(patched), asOf(fresh))) return null

	const fields = new Set<string>()
	for (const field of BOARD_FIELDS) if (!isSame(patched[field], fresh[field])) fields.add(`board.${field}`)
	const epicsOf = (board: TrackerLoaderData) => board.epics.map(({ progress: _, ...epic }) => epic)
	if (!isSame(epicsOf(patched), epicsOf(fresh))) fields.add('board.epics')

	// At this address, which may have changed since the patched board was made
	const open = openStoryAt(patched, search)
	if (open) {
		const shownAs = ({ linkedNumber, linkedStory, closedStory }: Pick<TrackerLoaderData, keyof LinkedFields>) => [
			linkedNumber,
			linkedStory?.id,
			closedStory?.id,
		]
		if (!isSame(shownAs(open), shownAs(fresh))) fields.add('board.open')
		if (fresh.missingStory) fields.add('board.missingStory')
		// Without its text the card asks for it, so only one that is there can be wrong
		const { openDescription: text } = fresh
		if (open.openDescription && text && !isSame(open.openDescription, text)) fields.add('board.openDescription')
	}

	const cardsOf = (board: TrackerLoaderData, apart: Partial<LinkedFields> | null) => {
		const stories = [...LISTS.flatMap(list => board[list]), apart?.linkedStory, apart?.closedStory].filter(story => !!story)
		return new Map(stories.map(story => [story.id, new Map<string, unknown>(Object.entries(story))]))
	}
	const [mine, theirs] = [cardsOf(patched, open), cardsOf(fresh, open && fresh)]
	const extra = [...mine.keys()].filter(id => !theirs.has(id)).length
	const missing = [...theirs.keys()].filter(id => !mine.has(id)).length
	let changed = 0
	for (const [id, card] of mine) {
		const wanted = theirs.get(id)
		if (!wanted) continue
		const wrong = Object.keys(STORY_FIELDS).filter(field => !isSame(card.get(field), wanted.get(field)))
		if (wrong.length > 0) changed++
		for (const field of wrong) fields.add(`story.${field}`)
	}
	const orderOf = (board: TrackerLoaderData) => LISTS.map(list => board[list].map(s => s.id))
	if (extra + missing === 0 && !isSame(orderOf(patched), orderOf(fresh))) fields.add('board.order')
	return fields.size + extra + missing === 0 ? null : { fields: [...fields], changed, extra, missing }
}

const reported = new Set<string>()

/** Tells the server, once per project for as long as the page is open. Nobody waits for it, and nobody hears if it fails. */
export function reportDrift(projectId: string, report: DriftReport): void {
	if (reported.has(projectId)) return
	reported.add(projectId)
	fetch(`/tracker/${projectId}/drift`, { method: 'POST', body: jsonToFormData(report) }).catch(() => {})
}
