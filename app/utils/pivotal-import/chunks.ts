import type { ImportStory } from './mapping'

// D1 caps a statement at 98 bound values; rows per INSERT for each table's column count
const BIND_LIMIT = 98
export const STORY_ROWS_PER_INSERT = Math.floor(BIND_LIMIT / 15)
export const COMMENT_ROWS_PER_INSERT = Math.floor(BIND_LIMIT / 5)
export const LABEL_ROWS_PER_INSERT = Math.floor(BIND_LIMIT / 2)
export const NEW_LABEL_ROWS_PER_INSERT = Math.floor(BIND_LIMIT / 5)
// Story history rows (10 columns); the import writes one "created" row per story
export const EVENT_ROWS_PER_INSERT = Math.floor(BIND_LIMIT / 10)
export const OWNER_ROWS_PER_INSERT = Math.floor(BIND_LIMIT / 3)

// A Worker invocation may run 1000 D1 queries; one request stays far below that
export const MAX_INSERTS_PER_REQUEST = 300
const MAX_REQUEST_BYTES = 1_500_000

function inserts(stories: number, comments: number, labels: number, owners = 0): number {
	return (
		Math.ceil(stories / STORY_ROWS_PER_INSERT) +
		Math.ceil(stories / EVENT_ROWS_PER_INSERT) +
		Math.ceil(comments / COMMENT_ROWS_PER_INSERT) +
		Math.ceil(labels / LABEL_ROWS_PER_INSERT) +
		Math.ceil(owners / OWNER_ROWS_PER_INSERT)
	)
}

type Counted = Pick<ImportStory, 'comments' | 'labels'> & { ownedBy?: readonly string[] }

export function insertCount(stories: ReadonlyArray<Counted>): number {
	const comments = stories.reduce((n, s) => n + s.comments.length, 0)
	const labels = stories.reduce((n, s) => n + s.labels.length, 0)
	const owners = stories.reduce((n, s) => n + (s.ownedBy?.length ?? 0), 0)
	return inserts(stories.length, comments, labels, owners)
}

/** Splits stories, in order, into requests that each stay inside the insert and size budgets. */
export function chunkStories(stories: ImportStory[]): ImportStory[][] {
	const chunks: ImportStory[][] = []
	let chunk: ImportStory[] = []
	let bytes = 0
	let comments = 0
	let labels = 0
	let owners = 0
	for (const story of stories) {
		const size = JSON.stringify(story).length
		const over =
			bytes + size > MAX_REQUEST_BYTES ||
			inserts(chunk.length + 1, comments + story.comments.length, labels + story.labels.length, owners + story.ownedBy.length) >
				MAX_INSERTS_PER_REQUEST
		if (chunk.length > 0 && over) {
			chunks.push(chunk)
			chunk = []
			bytes = comments = labels = owners = 0
		}
		chunk.push(story)
		bytes += size
		comments += story.comments.length
		labels += story.labels.length
		owners += story.ownedBy.length
	}
	if (chunk.length > 0) chunks.push(chunk)
	return chunks
}

export function splitEvery<T>(items: T[], size: number): T[][] {
	const parts: T[][] = []
	for (let i = 0; i < items.length; i += size) parts.push(items.slice(i, i + size))
	return parts
}
