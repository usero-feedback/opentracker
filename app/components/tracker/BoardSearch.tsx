import { useCallback, useEffect, useRef, useState, type RefObject } from 'react'
import { useFetcher, useParams } from 'react-router'
import { Search } from 'lucide-react'
import type { FoundStories } from '~/routes/tracker.$projectId_.search'
import { matchesShortcut } from '~/hooks/use-keyboard-shortcut'
import { isSearch, parseSearch, SEARCH_MAX } from '~/utils/search-query'
import type { SearchRow } from '~/utils/story-search.server'
import { storyStateConfig } from './constants'

const TYPING_MS = 250

interface BoardSearch {
	/** What is in the box */
	text: string
	type: (text: string) => void
	/** Searches now, without waiting for a pause in typing */
	submit: () => void
	clear: () => void
	/** The search on screen; null shows the board */
	query: string | null
	/** null until the server has answered this query */
	answer: FoundStories | null
	/** The story last opened from these results, so Back returns to its row */
	opened: RefObject<string | null>
}

/** The board's search box: the query lives in the URL, a pause behind what is typed. */
export function useBoardSearch(query: string, setQuery: (query: string) => void): BoardSearch {
	const { projectId } = useParams()
	const [text, setText] = useState(query)
	const timer = useRef<ReturnType<typeof setTimeout>>(undefined)
	const sent = useRef(query)
	useEffect(() => () => clearTimeout(timer.current), [])
	// Back, Forward and opening a story change the URL without the box
	useEffect(() => {
		if (query === sent.current) return
		sent.current = query
		clearTimeout(timer.current)
		setText(query)
	}, [query])

	const search = (next: string) => {
		clearTimeout(timer.current)
		sent.current = next.trim()
		setQuery(next.trim())
	}

	const fetcher = useFetcher<FoundStories>()
	const load = useRef(fetcher.load)
	load.current = fetcher.load
	const searching = isSearch(query)
	const ask = useCallback(
		() => void load.current(`/tracker/${projectId}/search?${new URLSearchParams({ q: query }).toString()}`),
		[projectId, query],
	)
	useEffect(() => {
		if (searching) ask()
	}, [searching, ask])

	const clear = () => {
		setText('')
		search('')
	}
	// Anywhere on the page while results show; the box has its own
	const escape = useRef(clear)
	escape.current = clear
	useEffect(() => {
		if (!searching) return
		const onKeyDown = (e: KeyboardEvent) => {
			if (matchesShortcut(e, 'Escape')) escape.current()
		}
		window.addEventListener('keydown', onKeyDown)
		return () => window.removeEventListener('keydown', onKeyDown)
	}, [searching])
	const opened = useRef<string | null>(null)

	return {
		text,
		type: next => {
			setText(next)
			opened.current = null
			clearTimeout(timer.current)
			if (next.trim() === '') search('')
			else timer.current = setTimeout(() => search(next), TYPING_MS)
		},
		// The same search again is a retry
		submit: () => (searching && text.trim() === query ? ask() : search(text)),
		clear,
		query: searching ? query : null,
		answer: text.trim() === query && fetcher.data?.query === query ? fetcher.data : null,
		opened,
	}
}

export function SearchBox({
	search,
	inputRef,
	onHelp,
}: {
	search: BoardSearch
	inputRef: RefObject<HTMLInputElement | null>
	onHelp: () => void
}) {
	return (
		<form
			role='search'
			onSubmit={e => {
				e.preventDefault()
				search.submit()
				// Puts a phone's keyboard away, so the results show
				if (window.matchMedia('(pointer: coarse)').matches) inputRef.current?.blur()
			}}
			className='flex h-11 shrink-0 items-center gap-2 border-b border-slate-700 bg-slate-900 px-3'
		>
			<div className='relative min-w-0 flex-1 sm:max-w-md'>
				<Search className='absolute left-2 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-500' />
				{/* 16px on a phone, or iOS zooms the page */}
				<input
					ref={inputRef}
					type='text'
					enterKeyHint='search'
					autoCapitalize='none'
					autoCorrect='off'
					spellCheck={false}
					maxLength={SEARCH_MAX}
					placeholder='Search stories'
					aria-label='Search stories'
					value={search.text}
					onChange={e => search.type(e.target.value)}
					onKeyDown={e => {
						if (e.key !== 'Escape' || e.nativeEvent.isComposing) return
						if (search.text === '') e.currentTarget.blur()
						else search.clear()
					}}
					className='w-full rounded border border-slate-700 bg-slate-800 py-1 pl-7 pr-2 text-base text-slate-200 placeholder-slate-500 focus:border-slate-600 focus:outline-none sm:text-xs'
				/>
			</div>
			{search.text !== '' && (
				<button type='button' onClick={search.clear} className='shrink-0 px-1 py-1.5 text-xs text-slate-400 hover:text-slate-200'>
					Clear
				</button>
			)}
			<button
				type='button'
				onClick={onHelp}
				aria-label='Search help'
				className='h-8 w-8 shrink-0 rounded text-sm text-slate-400 transition-colors hover:bg-slate-800 hover:text-slate-200'
			>
				?
			</button>
		</form>
	)
}

const stories = (count: number) => `${count.toLocaleString('en')} ${count === 1 ? 'story' : 'stories'}`

/** Every story in the project the search found, in board order, each opening where it lives. */
export function SearchResults({
	query,
	answer,
	opened,
	currentNumbers,
	onOpen,
	onIncludeDone,
}: {
	query: string
	answer: FoundStories | null
	opened: RefObject<string | null>
	/** Stories in the iteration under way; the rest of the column is the backlog */
	currentNumbers: ReadonlySet<number>
	onOpen: (story: SearchRow) => void
	onIncludeDone: () => void
}) {
	const { id } = parseSearch(query)
	const placeOf = (story: SearchRow) => {
		if (story.state === 'accepted') return 'Done'
		if (story.state === 'unscheduled') return 'the Icebox'
		return currentNumbers.has(story.number) ? 'Current' : 'the Backlog'
	}
	const where = (story: SearchRow, named: readonly string[]) => {
		// Its number here is on the row already
		const wasPivotal = id !== null && named.includes(story.id) && story.number !== Number(id)
		if (wasPivotal) return `Was Pivotal ${id}, now in ${placeOf(story)}`
		const isSaid = story.state === 'accepted' || story.state === 'unscheduled'
		return `In ${placeOf(story)}${isSaid ? '' : `, ${storyStateConfig[story.state].label.toLowerCase()}`}`
	}
	const found = answer && 'rows' in answer ? answer : null
	return (
		<section aria-label='Search results' className='flex min-w-0 flex-1 flex-col overflow-hidden bg-slate-900/30'>
			<div
				role='status'
				className='flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-slate-700 px-3 py-2 text-xs text-slate-400'
			>
				{answer === null && <span>Searching</span>}
				{answer && 'error' in answer && <span className='text-red-300'>{answer.error}</span>}
				{found && <span>{found.total === 0 ? `No stories match ${query}` : stories(found.total)}</span>}
				{found && found.total > found.rows.length && <span>Showing the first {found.rows.length}</span>}
				{found && found.acceptedToo > 0 && (
					<button
						type='button'
						onClick={onIncludeDone}
						className='text-green-400 underline decoration-green-800 underline-offset-4 hover:decoration-green-400'
					>
						{found.acceptedToo.toLocaleString('en')} accepted {found.acceptedToo === 1 ? 'story matches' : 'stories match'} too
					</button>
				)}
			</div>
			{found && found.rows.length > 0 && (
				<ul aria-label='Stories found' className='flex-1 overflow-y-auto'>
					{found.rows.map(story => (
						<li key={story.id} className='border-b border-slate-800'>
							<button
								type='button'
								ref={row => {
									if (row && opened.current === story.id) {
										opened.current = null
										row.focus()
									}
								}}
								onClick={() => {
									opened.current = story.id
									onOpen(story)
								}}
								className='flex w-full items-baseline gap-2 px-3 py-2.5 text-left transition-colors hover:bg-slate-800 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-slate-400'
							>
								<span className='shrink-0 font-mono text-xs text-slate-400'>TR-{story.number}</span>
								<span className='min-w-0 flex-1'>
									<span className='block truncate text-sm text-slate-200'>{story.title}</span>
									<span className='mt-0.5 block text-xs text-slate-400'>{where(story, found.named)}</span>
								</span>
							</button>
						</li>
					))}
				</ul>
			)}
		</section>
	)
}
