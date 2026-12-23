import type { StoryState } from '../tracker-db.server'
import { CsvError, parseCsv, unescapeFormula } from './csv'

export class PivotalImportError extends Error {}

export type PivotalType = 'feature' | 'bug' | 'chore' | 'release' | 'epic'

export interface PivotalComment {
	text: string
	author: string | null
	date: Date | null
}

export interface PivotalStory {
	/** Spreadsheet row number, header is row 1 */
	row: number
	id: string
	/** The Pivotal Id column of a CSV opentracker exported, whose Id is the story's number there */
	pivotalId: string
	title: string
	labels: string[]
	iteration: number | null
	iterationStart: Date | null
	iterationEnd: Date | null
	type: PivotalType
	estimate: number | null
	priority: string
	state: StoryState
	createdAt: Date | null
	acceptedAt: Date | null
	deadline: Date | null
	requestedBy: string
	description: string
	url: string
	ownedBy: string[]
	blockers: Array<{ text: string; resolved: boolean }>
	comments: PivotalComment[]
	tasks: Array<{ text: string; done: boolean }>
	pullRequests: string[]
	branches: string[]
}

const TYPES: readonly PivotalType[] = ['feature', 'bug', 'chore', 'release', 'epic']
// closed is ours, from our own CSV export
const STATES: readonly StoryState[] = [
	'unscheduled',
	'unstarted',
	'started',
	'finished',
	'delivered',
	'accepted',
	'rejected',
	'closed',
]
const REQUIRED = ['title', 'type', 'current state'] as const

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec']
const ISO_DATETIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/

/** Pivotal writes dates as "Oct 15, 2014", sometimes with a time after; anything ISO-like is accepted too. Returns UTC midnight unless given a full ISO timestamp. */
export function parsePivotalDate(value: string): Date | null {
	const text = value.trim()
	if (!text) return null
	const match = /^([A-Za-z]{3})[a-z]*\.? (\d{1,2}),? (\d{4})/.exec(text)
	if (match) {
		const month = MONTHS.indexOf(match[1].toLowerCase())
		const day = Number(match[2])
		if (month === -1 || day < 1 || day > 31) return null
		return new Date(Date.UTC(Number(match[3]), month, day))
	}
	// Our own export writes full timestamps; keep the time so a round trip keeps the order
	if (ISO_DATETIME.test(text)) {
		const date = new Date(text)
		if (!Number.isNaN(date.getTime())) return date
	}
	const iso = /^(\d{4})-(\d{2})-(\d{2})/.exec(text)
	if (iso) return new Date(Date.UTC(Number(iso[1]), Number(iso[2]) - 1, Number(iso[3])))
	return null
}

/** Exported comments end with "(Author Name - Oct 15, 2014)"; ours end with "(2026-12-17T10:00:00.000Z)" and have no author. */
export function parsePivotalComment(value: string): PivotalComment {
	const match = /\(([^()]+?) - ([^()]+)\)\s*$/.exec(value)
	const date = match ? parsePivotalDate(match[2]) : null
	if (match && date) return { text: value.slice(0, match.index).trim(), author: match[1].trim(), date }
	const stamp = /\(([^()\s]+)\)\s*$/.exec(value)
	if (stamp && ISO_DATETIME.test(stamp[1])) {
		return { text: value.slice(0, stamp.index).trim(), author: null, date: parsePivotalDate(stamp[1]) }
	}
	return { text: value.trim(), author: null, date: null }
}

function readRows(text: string): string[][] {
	try {
		return parseCsv(text).map(row => row.map(unescapeFormula))
	} catch (error) {
		if (error instanceof CsvError) throw new PivotalImportError(error.message)
		throw error
	}
}

export function parsePivotalCsv(text: string): PivotalStory[] {
	const rows = readRows(text)
	if (rows.length === 0) throw new PivotalImportError('The file is empty.')
	const headers = rows[0].map(h => h.trim().toLowerCase())
	const missing = REQUIRED.filter(name => !headers.includes(name))
	if (missing.length > 0) {
		const quoted = missing.map(name => `"${name.replace(/\b\w/g, c => c.toUpperCase())}"`)
		const names = quoted.length > 1 ? `${quoted.slice(0, -1).join(', ')} or ${quoted[quoted.length - 1]}` : quoted[0]
		throw new PivotalImportError(`This doesn't look like a Pivotal Tracker export. It has no ${names} column.`)
	}

	const first = (cells: string[], name: string): string => {
		const index = headers.indexOf(name)
		return index === -1 ? '' : (cells[index] ?? '').trim()
	}
	const all = (cells: string[], name: string): string[] =>
		headers.flatMap((header, index) => (header === name ? [(cells[index] ?? '').trim()] : []))
	// Task/Task Status and Blocker/Blocker Status come in pairs; empty pairs are skipped
	const pairs = (cells: string[], name: string, status: string): Array<[string, string]> => {
		const names = all(cells, name)
		const statuses = all(cells, status)
		return names.flatMap((value, i): Array<[string, string]> => (value ? [[value, statuses[i] ?? '']] : []))
	}

	const stories = rows.slice(1).map((cells, index): PivotalStory => {
		const row = index + 2
		const title = first(cells, 'title')
		if (!title) throw new PivotalImportError(`Row ${row} has no title.`)

		const typeText = first(cells, 'type').toLowerCase()
		const type = TYPES.find(t => t === typeText)
		if (!type) throw new PivotalImportError(`Row ${row} ("${title}") has an unknown type "${first(cells, 'type')}".`)

		const stateText = first(cells, 'current state').toLowerCase()
		// Planned mode's "planned" sits in the backlog like unstarted; epics have no state
		const state = stateText === 'planned' ? 'unstarted' : STATES.find(s => s === stateText)
		if (!state && type !== 'epic') {
			throw new PivotalImportError(`Row ${row} ("${title}") has an unknown state "${first(cells, 'current state')}".`)
		}

		const estimateText = first(cells, 'estimate')
		const estimate = estimateText === '' ? null : Number(estimateText)
		if (estimate !== null && !Number.isFinite(estimate)) {
			throw new PivotalImportError(`Row ${row} ("${title}") has an estimate that isn't a number: "${estimateText}".`)
		}

		const iterationText = first(cells, 'iteration')
		const iteration = /^\d+$/.test(iterationText) ? Number(iterationText) : null

		return {
			row,
			id: first(cells, 'id'),
			pivotalId: first(cells, 'pivotal id'),
			title,
			labels: [
				...new Set(
					first(cells, 'labels')
						.split(',')
						.map(l => l.trim())
						.filter(Boolean),
				),
			],
			iteration,
			iterationStart: parsePivotalDate(first(cells, 'iteration start')),
			iterationEnd: parsePivotalDate(first(cells, 'iteration end')),
			type,
			estimate: estimate !== null && estimate < 0 ? null : estimate,
			priority: first(cells, 'priority'),
			state: state ?? 'unscheduled',
			createdAt: parsePivotalDate(first(cells, 'created at')),
			acceptedAt: parsePivotalDate(first(cells, 'accepted at')),
			deadline: parsePivotalDate(first(cells, 'deadline')),
			requestedBy: first(cells, 'requested by'),
			description: first(cells, 'description'),
			url: first(cells, 'url'),
			ownedBy: all(cells, 'owned by').filter(Boolean),
			blockers: pairs(cells, 'blocker', 'blocker status').map(([text, status]) => ({
				text,
				resolved: status.toLowerCase() === 'resolved',
			})),
			comments: all(cells, 'comment').filter(Boolean).map(parsePivotalComment),
			tasks: pairs(cells, 'task', 'task status').map(([text, status]) => ({
				text,
				done: status.toLowerCase() === 'completed',
			})),
			pullRequests: all(cells, 'pull request').filter(Boolean),
			branches: all(cells, 'git branch').filter(Boolean),
		}
	})

	if (stories.length === 0) throw new PivotalImportError('The file has a header row but no stories.')
	return stories
}
