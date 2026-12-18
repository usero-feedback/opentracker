import type { StoryState } from '~/utils/tracker-db.server'
import { parseStoryParam, type StoryParam } from './story-link'

export type BoardView = 'current' | 'icebox' | 'done' | 'mine' | 'epics'

export interface BoardUrl {
	view: BoardView
	epicId: string | null
	story: StoryParam | null
}

const VIEWS: readonly BoardView[] = ['current', 'icebox', 'done', 'mine', 'epics']

/** What a board URL shows: ?view=, ?epic= and ?story=. */
export function readBoardUrl(search: string): BoardUrl {
	const params = new URLSearchParams(search)
	const epicId = params.get('epic')
	const view = VIEWS.find(v => v === params.get('view')) ?? (epicId === null ? 'current' : 'epics')
	return { view, epicId, story: parseStoryParam(params.get('story')) }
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
	edit(search, { story: number === null ? null : String(number) })

/** Another view closes the epic and story open in this one. */
export const withView = (search: string, view: BoardView): string =>
	edit(search, { view: view === 'current' ? null : view, epic: null, story: null })

export const withEpic = (search: string, epicId: string | null): string =>
	edit(search, { view: epicId === null ? 'epics' : null, epic: epicId, story: null })

/** The view that shows the story a link names; the link's own view if the story is in it. */
export function viewForStory({ view }: BoardUrl, story: { state: StoryState }, inEpic: boolean): BoardView {
	if (view === 'epics' && inEpic) return view
	if (story.state === 'accepted') return 'done'
	return view === 'icebox' && story.state === 'unscheduled' ? 'icebox' : 'current'
}

/** Moving around one board only loads what it doesn't already have. */
export function needsBoardLoad(from: URL, to: URL, hasStory: (param: StoryParam) => boolean): boolean {
	const before = readBoardUrl(from.search)
	const after = readBoardUrl(to.search)
	if (after.view === 'done' && before.view !== 'done') return true
	if (after.epicId !== null && after.epicId !== before.epicId) return true
	return after.story !== null && !hasStory(after.story)
}
