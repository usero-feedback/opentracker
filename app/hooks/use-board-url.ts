import { useEffect, useMemo, useRef, useState } from 'react'
import { useLocation, useNavigate, useNavigation } from 'react-router'
import type { Story } from '~/components/tracker/types'
import {
	readBoardUrl,
	viewForStory,
	withDoneLimit,
	withEpic,
	withQuery,
	withStory,
	withView,
	type BoardView,
} from '~/utils/board-url'

interface BoardLocation {
	view: BoardView
	epicId: string | null
	/** The open story */
	storyNumber: number | null
	/** What the search box looks for; '' when nothing */
	query: string
	/** A first search is a step in the browser's history, so Back leaves it; typing on is not */
	search: (query: string) => void
	/** Whether the URL names this story; null stands for any named by id */
	isLinkTo: (number: number | null) => boolean
	/** Opens a story as a step in the browser's history, so Back closes it */
	openStory: (number: number, view?: BoardView) => void
	closeStory: () => void
	changeView: (view: BoardView) => void
	openEpic: (epicId: string | null) => void
	showDone: (limit: number) => void
}

const openedHere = (state: unknown): boolean => typeof state === 'object' && state !== null && 'openedHere' in state

/** The view, epic and story on screen, kept in the URL. A link to a story lands on the view that has it. */
export function useBoardUrl({
	stories,
	linkedNumber,
	isInEpic,
}: {
	stories: readonly Story[]
	linkedNumber: number | null
	isInEpic: (story: Story, epicId: string) => boolean
}): BoardLocation {
	const location = useLocation()
	const navigation = useNavigation()
	const navigate = useNavigate()
	// Where a navigation is heading, so a view shows at once while its stories load
	const shown = navigation.location?.pathname === location.pathname ? navigation.location : location
	const url = useMemo(() => readBoardUrl(shown.search), [shown.search])
	const storyNumber = url.story === null ? null : 'number' in url.story ? url.story.number : linkedNumber
	const story = storyNumber === null ? undefined : stories.find(s => s.number === storyNumber)
	const home = story ? viewForStory(url, story, url.epicId !== null && isInEpic(story, url.epicId)) : null

	// The first paint, server included, is already the story's own view; the URL follows
	const [landing, setLanding] = useState(() => (home === url.view ? null : home))
	const landedOn = useRef<number | null>(null)
	useEffect(() => {
		if (storyNumber === null) landedOn.current = null
		if (home === null || landedOn.current === storyNumber) return
		landedOn.current = storyNumber
		if (home === url.view) return
		const search = withStory(withView(shown.search, home), storyNumber)
		void navigate({ search }, { replace: true, preventScrollReset: true, state: shown.state })
	}, [storyNumber, home, url.view, shown, navigate])
	useEffect(() => {
		if (url.view === landing) setLanding(null)
	}, [url.view, landing])

	// A second Esc before the first has closed the story or search must not go back twice
	const closingFrom = useRef<string | null>(null)
	useEffect(() => {
		closingFrom.current = null
	}, [location.key])

	const replaceWith = (search: string) => {
		setLanding(null)
		void navigate({ search }, { replace: true, preventScrollReset: true })
	}

	/** Back to where it was opened from, or the board under it when it was linked to. */
	const leave = (search: string) => {
		if (closingFrom.current === location.key) return
		closingFrom.current = location.key
		if (openedHere(location.state)) void navigate(-1)
		else replaceWith(search)
	}

	return {
		view: landing ?? url.view,
		epicId: landing === null ? url.epicId : null,
		storyNumber,
		query: url.query,
		search: query => {
			if (query === url.query) return
			if (query === '') return leave(withQuery(location.search, ''))
			const isOn = url.query !== ''
			setLanding(null)
			void navigate(
				{ search: withQuery(location.search, query) },
				{ replace: isOn, state: isOn ? location.state : { openedHere: true }, preventScrollReset: true },
			)
		},
		isLinkTo: number => url.story !== null && ('number' in url.story ? url.story.number === number : number === null),
		openStory: (number, view) => {
			landedOn.current = number
			setLanding(null)
			const from = view === undefined ? location.search : withView(location.search, view)
			const isOpen = url.story !== null
			void navigate(
				{ search: withStory(from, number) },
				{
					// One open story is one step back, however many were looked at
					replace: isOpen,
					state: isOpen ? location.state : { openedHere: true },
					preventScrollReset: true,
					flushSync: true,
				},
			)
		},
		closeStory: () => {
			if (url.story !== null) leave(withStory(location.search, null))
		},
		changeView: view => {
			if (view !== url.view || url.epicId !== null || url.query !== '' || landing !== null)
				replaceWith(withView(location.search, view))
		},
		openEpic: epicId => replaceWith(withEpic(location.search, epicId)),
		// Closing a story opened before this then stays here, instead of going back to the shorter list
		showDone: limit => replaceWith(withDoneLimit(location.search, limit)),
	}
}
