import { UNSAFE_decodeViaTurboStream as decode } from 'react-router'
import type { TrackerLoaderData } from '~/components/tracker/types'
import { namesStory, parseStoryParam } from '~/utils/story-link'

export const BOARD_ROUTE = 'routes/tracker.$projectId'

const isBoard = (data: unknown): data is TrackerLoaderData =>
	typeof data === 'object' && data !== null && 'currentStories' in data

/** A plain board as a link into it asks for it, or null when only the server can tell. */
export function boardAt(board: TrackerLoaderData, search: string): TrackerLoaderData | null {
	const params = new URLSearchParams(search)
	const story = parseStoryParam(params.get('story'))
	params.delete('story')
	if (params.size > 0) return null
	if (story === null) return board
	const linked = [...board.currentStories, ...board.iceboxStories, ...board.acceptedStories].find(namesStory(story))
	return linked ? { ...board, linkedNumber: linked.number } : null
}

/**
 * The board's own data, as the router would ask for it. Not a fetcher: those follow redirects and show errors.
 * Anything but a board is null, and the click then meets the redirect or the 404 itself.
 */
export async function fetchBoard(href: string, signal: AbortSignal): Promise<TrackerLoaderData | null> {
	const url = new URL(href, window.location.origin)
	url.pathname += '.data'
	url.searchParams.set('_routes', BOARD_ROUTE)
	const res = await fetch(url, { signal })
	if (!res.ok || res.body === null) return null
	const { value } = await decode(res.body, window)
	if (typeof value !== 'object' || value === null) return null
	const answer: unknown = Object.entries(value).find(([route]) => route === BOARD_ROUTE)?.[1]
	return typeof answer === 'object' && answer !== null && 'data' in answer && isBoard(answer.data) ? answer.data : null
}
