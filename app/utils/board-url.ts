import type { StoryState } from '~/utils/tracker-db.server'
import { parseDoneLimit } from './done-window'
import { SEARCH_MAX } from './search-query'
import { parseStoryParam, type StoryParam } from './story-link'

export type BoardView = 'current' | 'icebox' | 'done' | 'mine' | 'epics'

export interface BoardUrl {
	view: BoardView
	epicId: string | null
	story: StoryParam | null
	/** What the search box holds; an open story shows on the board instead */
	query: string
	/** How many accepted stories Done asks for, at least */
	doneLimit: number
}

const VIEWS: readonly BoardView[] = ['current', 'icebox', 'done', 'mine', 'epics']

/** What a board URL shows: ?view=, ?epic=, ?story=, ?q= and ?show=. */
export function readBoardUrl(search: string): BoardUrl {
	const params = new URLSearchParams(search)
	const epicId = params.get('epic')
	const view = VIEWS.find(v => v === params.get('view')) ?? (epicId === null ? 'current' : 'epics')
	const story = parseStoryParam(params.get('story'))
	return {
		view,
		epicId,
		story,
		query:
			story === null
				? (params
						.get('q')
						?.trim()
						.slice(0, SEARCH_MAX)
						.replace(/\p{Cs}/gu, '')
						.trim() ?? '')
				: '',
		doneLimit: parseDoneLimit(params.get('show')),
	}
}

function edit(search: string, changes: Record<string, string | null>): string {
	const params = new URLSearchParams(search)
	for (const [name, value] of Object.entries(changes)) {
		if (value === null) params.delete(name)
		else params.set(name, value)
	}
	const next = params.toString()
	return next === '' ? '' : `?${next}`
}

export const withStory = (search: string, number: number | null): string =>
	edit(search, { story: number === null ? null : String(number), q: null })

/** A search over this view; '' goes back to the view. */
export const withQuery = (search: string, query: string): string => edit(search, { q: query === '' ? null : query, story: null })

/** Another view closes the epic, story and search open in this one. */
export const withView = (search: string, view: BoardView): string => {
	const show = view === 'done' ? new URLSearchParams(search).get('show') : null
	return edit(search, { view: view === 'current' ? null : view, epic: null, story: null, q: null, show })
}

export const withDoneLimit = (search: string, limit: number): string => edit(search, { show: String(limit) })

export const withEpic = (search: string, epicId: string | null): string =>
	edit(search, { view: epicId === null ? 'epics' : null, epic: epicId, story: null, q: null, show: null })

/** The view that shows the story a link names; the link's own view if the story is in it. */
export function viewForStory({ view }: BoardUrl, story: { state: StoryState }, inEpic: boolean): BoardView {
	// In no list, so it opens over the board
	if (story.state === 'closed') return 'current'
	if (view === 'epics' && inEpic) return view
	if (story.state === 'accepted') return 'done'
	return view === 'icebox' && story.state === 'unscheduled' ? 'icebox' : 'current'
}

/** Moving around one board only loads what it doesn't already have. A patched one has the epics' progress from before its patches. */
export function needsBoardLoad(from: URL, to: URL, hasStory: (param: StoryParam) => boolean, isPatched = false): boolean {
	const before = readBoardUrl(from.search)
	const after = readBoardUrl(to.search)
	if (isPatched && after.view === 'epics') return true
	if (after.view === 'done' && (before.view !== 'done' || after.doneLimit > before.doneLimit)) return true
	if (after.epicId !== null && after.epicId !== before.epicId) return true
	return after.story !== null && !hasStory(after.story)
}
