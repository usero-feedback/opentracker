import type { ImportStory } from './mapping'

// D1 caps a statement at 98 bound values; rows per INSERT for each table's column count. Prisma splits a longer one, uncounted
const BIND_LIMIT = 98
export const STORY_ROWS_PER_INSERT = Math.floor(BIND_LIMIT / 19)
export const COMMENT_ROWS_PER_INSERT = Math.floor(BIND_LIMIT / 5)
export const LABEL_ROWS_PER_INSERT = Math.floor(BIND_LIMIT / 2)
export const NEW_LABEL_ROWS_PER_INSERT = Math.floor(BIND_LIMIT / 5)
export const EPIC_ROWS_PER_INSERT = Math.floor(BIND_LIMIT / 6)
// Story history rows (10 columns); the import writes one "created" row per story
export const EVENT_ROWS_PER_INSERT = Math.floor(BIND_LIMIT / 10)
// One removal on many stories leaves newValue out
export const REMOVAL_ROWS_PER_INSERT = Math.floor(BIND_LIMIT / 9)
export const OWNER_ROWS_PER_INSERT = Math.floor(BIND_LIMIT / 3)
export const BLOCKER_ROWS_PER_INSERT = Math.floor(BIND_LIMIT / 4)
export const DELIVERY_ROWS_PER_INSERT = Math.floor(BIND_LIMIT / 6)
export const REPO_ROWS_PER_INSERT = Math.floor(BIND_LIMIT / 3)
// A full export's story rows also carry finishedAt, startedAt and startedByKeyId, its comments their id, author and GitHub login
export const EXPORT_STORY_ROWS_PER_INSERT = Math.floor(BIND_LIMIT / 22)
export const EXPORT_COMMENT_ROWS_PER_INSERT = Math.floor(BIND_LIMIT / 7)

// A Worker invocation may run 1000 D1 queries; one request stays far below that
export const MAX_INSERTS_PER_REQUEST = 300
// A story whose history alone is over budget goes in a request of its own, still under the cap
export const MAX_INSERTS_ONE_STORY = 900
// Links between imported stories, sent once all of them are in
export const MAX_BLOCKERS_PER_REQUEST = 1000
const MAX_REQUEST_BYTES = 1_500_000

/** Rows one chunk writes to each table. */
export interface RowCounts {
	stories: number
	comments: number
	labels: number
	owners: number
	events: number
}

const NO_ROWS: RowCounts = { stories: 0, comments: 0, labels: 0, owners: 0, events: 0 }

interface RowsPerInsert {
	stories: number
	comments: number
}
const PIVOTAL_INSERTS: RowsPerInsert = { stories: STORY_ROWS_PER_INSERT, comments: COMMENT_ROWS_PER_INSERT }
const EXPORT_INSERTS: RowsPerInsert = { stories: EXPORT_STORY_ROWS_PER_INSERT, comments: EXPORT_COMMENT_ROWS_PER_INSERT }

function inserts(rows: RowCounts, perInsert: RowsPerInsert): number {
	return (
		Math.ceil(rows.stories / perInsert.stories) +
		Math.ceil(rows.events / EVENT_ROWS_PER_INSERT) +
		Math.ceil(rows.comments / perInsert.comments) +
		Math.ceil(rows.labels / LABEL_ROWS_PER_INSERT) +
		Math.ceil(rows.owners / OWNER_ROWS_PER_INSERT)
	)
}

const add = (a: RowCounts, b: RowCounts): RowCounts => ({
	stories: a.stories + b.stories,
	comments: a.comments + b.comments,
	labels: a.labels + b.labels,
	owners: a.owners + b.owners,
	events: a.events + b.events,
})

type PivotalCounted = Pick<ImportStory, 'comments' | 'labels'> & { ownedBy?: readonly string[] }

/** A Pivotal story writes itself, its comments, its labels, its owners and one "created" history row. */
const pivotalRows = (story: PivotalCounted): RowCounts => ({
	stories: 1,
	comments: story.comments.length,
	labels: story.labels.length,
	owners: story.ownedBy?.length ?? 0,
	events: 1,
})

/** A story from a full export also writes its history and one "imported" row. */
export const exportRows = (story: {
	comments: unknown[]
	labels: unknown[]
	owners: unknown[]
	history: unknown[]
}): RowCounts => ({
	stories: 1,
	comments: story.comments.length,
	labels: story.labels.length,
	owners: story.owners.length,
	events: story.history.length + 1,
})

const total = <T>(items: readonly T[], rows: (item: T) => RowCounts) => items.reduce((n, item) => add(n, rows(item)), NO_ROWS)

export function insertCount(stories: ReadonlyArray<PivotalCounted>): number {
	return inserts(total(stories, pivotalRows), PIVOTAL_INSERTS)
}

export function exportInsertCount(stories: ReadonlyArray<Parameters<typeof exportRows>[0]>): number {
	return inserts(total(stories, exportRows), EXPORT_INSERTS)
}

/** Splits items, in order, into requests that each stay inside the insert and size budgets. */
function chunkBy<T>(items: T[], rows: (item: T) => RowCounts, perInsert: RowsPerInsert): T[][] {
	const chunks: T[][] = []
	let chunk: T[] = []
	let bytes = 0
	let counts = NO_ROWS
	for (const item of items) {
		const size = JSON.stringify(item).length
		const next = add(counts, rows(item))
		const over = bytes + size > MAX_REQUEST_BYTES || inserts(next, perInsert) > MAX_INSERTS_PER_REQUEST
		if (chunk.length > 0 && over) {
			chunks.push(chunk)
			chunk = []
			bytes = 0
			counts = NO_ROWS
		}
		chunk.push(item)
		bytes += size
		counts = add(counts, rows(item))
	}
	if (chunk.length > 0) chunks.push(chunk)
	return chunks
}

export function chunkStories(stories: ImportStory[]): ImportStory[][] {
	return chunkBy(stories, pivotalRows, PIVOTAL_INSERTS)
}

export function chunkExportStories<T extends Parameters<typeof exportRows>[0]>(stories: T[]): T[][] {
	return chunkBy(stories, exportRows, EXPORT_INSERTS)
}

export function splitEvery<T>(items: T[], size: number): T[][] {
	const parts: T[][] = []
	for (let i = 0; i < items.length; i += size) parts.push(items.slice(i, i + size))
	return parts
}
