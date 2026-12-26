import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from 'react'
import { useFetcher, useParams } from 'react-router'
import { Search, X } from 'lucide-react'
import type { FoundStories } from '~/routes/tracker.$projectId_.search'
import { matchesShortcut } from '~/hooks/use-keyboard-shortcut'
import { cn } from '~/lib/utils'
import { isSearch, parseSearch, SEARCH_MAX } from '~/utils/search-query'
import type { SearchRow } from '~/utils/story-search.server'
import { stateLook } from './constants'
import { SearchExamples } from './SearchHelp'
import { foundIn, titleShows } from './search-match'
import { useDescriptionsOf } from './use-description'
import type { Label, Story } from './types'

const TYPING_MS = 250

interface BoardSearch {
	/** What is in the box */
	text: string
	type: (text: string) => void
	/** Searches now, without waiting for a pause in typing */
	submit: () => void
	/** Puts this in the box and searches for it */
	run: (text: string) => void
	clear: () => void
	/** The search on screen; null shows the board */
	query: string | null
	/** null until the server has answered this query */
	answer: FoundStories | null
	/** What the last search of this run found, to show dimmed until there is an answer */
	previous: FoundStories | null
	/** The story last opened from these results, so Back returns to its row */
	opened: RefObject<string | null>
}

/** The board's search box: the query lives in the URL, a pause behind what is typed. */
export function useBoardSearch(query: string, setQuery: (query: string) => void, openStory: number | null): BoardSearch {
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

	// A story opened mid-typing stays open: what was typed is dropped, not searched for over it
	const latestQuery = useRef(query)
	latestQuery.current = query
	useEffect(() => {
		if (openStory === null) return
		clearTimeout(timer.current)
		setText(latestQuery.current)
	}, [openStory])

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
		() => void load.current(`/tracker/${projectId}/search?${new URLSearchParams({ q: query, closed: '1' }).toString()}`),
		[projectId, query],
	)
	useEffect(() => {
		if (searching) ask()
	}, [searching, ask])
	// A board left in another tab may have changed since
	useEffect(() => {
		if (!searching) return
		const onVisible = () => document.visibilityState === 'visible' && ask()
		document.addEventListener('visibilitychange', onVisible)
		return () => document.removeEventListener('visibilitychange', onVisible)
	}, [searching, ask])
	// A new search starts clean, not over what an earlier one found
	const [spent, setSpent] = useState<FoundStories | undefined>(undefined)
	useEffect(() => {
		if (!searching) setSpent(fetcher.data)
	}, [searching, fetcher.data])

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

	const answer = text.trim() === query && fetcher.data?.query === query ? fetcher.data : null
	const previous = fetcher.data && fetcher.data !== spent && 'rows' in fetcher.data ? fetcher.data : null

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
		run: next => {
			setText(next)
			opened.current = null
			search(next)
		},
		clear,
		query: searching ? query : null,
		answer,
		previous,
		opened,
	}
}

export function SearchBox({
	search,
	inputRef,
	labels,
	open,
	onOpenChange,
	onHelp,
}: {
	search: BoardSearch
	inputRef: RefObject<HTMLInputElement | null>
	labels: readonly Label[]
	/** On a phone it opens over the board's top bar; elsewhere it is always there */
	open: boolean
	onOpenChange: (open: boolean) => void
	onHelp: () => void
}) {
	const [focused, setFocused] = useState(false)
	const isShown = open || search.text !== ''
	return (
		<form
			role='search'
			onSubmit={e => {
				e.preventDefault()
				search.submit()
				// Puts a phone's keyboard away, so the results show
				if (window.matchMedia('(pointer: coarse)').matches) inputRef.current?.blur()
			}}
			onFocus={() => setFocused(true)}
			onBlur={e => {
				if (e.currentTarget.contains(e.relatedTarget)) return
				setFocused(false)
				onOpenChange(false)
			}}
			className={cn(
				'relative h-11 shrink-0 items-center gap-1 border-b border-slate-700 bg-slate-900 px-3 md:flex',
				'max-md:absolute max-md:inset-0 max-md:z-10 max-md:h-auto',
				isShown ? 'max-md:flex' : 'max-md:hidden',
			)}
		>
			<div className='relative min-w-0 flex-1 md:max-w-sm'>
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
					placeholder='Search all stories'
					aria-label='Search stories'
					value={search.text}
					onChange={e => search.type(e.target.value)}
					onKeyDown={e => {
						if (e.key !== 'Escape' || e.nativeEvent.isComposing) return
						if (search.text === '') e.currentTarget.blur()
						else search.clear()
					}}
					className='w-full rounded border border-field bg-slate-800 py-1 pl-7 pr-2 text-base text-slate-200 placeholder:text-slate-500 focus:border-slate-300 focus:outline-none md:text-xs'
				/>
			</div>
			{(search.text !== '' || open) && (
				<button
					type='button'
					onClick={() => {
						search.clear()
						onOpenChange(false)
					}}
					aria-label={search.text === '' ? 'Close search' : 'Clear search'}
					title={search.text === '' ? 'Close' : 'Clear'}
					className={cn(
						'inline-flex h-8 w-8 shrink-0 items-center justify-center rounded text-slate-400 transition-colors hover:bg-slate-800 hover:text-slate-200 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-slate-400',
						search.text === '' && 'md:hidden',
					)}
				>
					<X className='h-4 w-4' />
				</button>
			)}
			{focused && search.text === '' && (
				<SearchExamples
					labels={labels}
					onPick={search.run}
					onAll={() => {
						inputRef.current?.blur()
						onHelp()
					}}
				/>
			)}
		</form>
	)
}

const stories = (count: number) => `${count.toLocaleString('en')} ${count === 1 ? 'story' : 'stories'}`

/** Every story in the project the search found, best match first, each opening where it lives. */
export function SearchResults({
	search,
	query,
	loaded,
	currentNumbers,
	onOpen,
	onIncludeDone,
	onOnlyClosed,
	onHelp,
}: {
	search: BoardSearch
	query: string
	/** The board's own stories, kept live, so a row never says less than the board knows */
	loaded: ReadonlyMap<string, Story>
	/** Stories in the iteration under way; the rest of the column is the backlog */
	currentNumbers: ReadonlySet<number>
	onOpen: (story: SearchRow) => void
	onIncludeDone: () => void
	onOnlyClosed: () => void
	onHelp: () => void
}) {
	const { answer, previous, opened } = search
	const { id, root } = parseSearch(query)
	const placeOf = (story: SearchRow) => {
		if (story.state === 'accepted') return 'Done'
		if (story.state === 'unscheduled') return 'the Icebox'
		return currentNumbers.has(story.number) ? 'Current' : 'the Backlog'
	}
	const where = (story: SearchRow, named: readonly string[]) => {
		// Its number here is on the row already
		const wasPivotal = id !== null && named.includes(story.id) && story.number !== Number(id)
		if (story.state === 'closed') return wasPivotal ? `Was Pivotal ${id}, now closed` : 'Closed'
		if (wasPivotal) return `Was Pivotal ${id}, now in ${placeOf(story)}`
		const isSaid = story.state === 'accepted' || story.state === 'unscheduled' || story.state === 'unstarted'
		return `In ${placeOf(story)}${isSaid ? '' : `, ${stateLook(story.state).label.toLowerCase()}`}`
	}
	// Said only when the title doesn't show it
	const whyFound = (row: SearchRow, live: Story | undefined): string | null => {
		if (!live) return titleShows(root, row.title) ? null : 'found outside its title'
		const place = foundIn(root, { ...live, description: descriptionOf(live) })
		return place && (place === 'elsewhere' ? 'found outside its title' : `found in ${place}`)
	}
	const found = answer && 'rows' in answer ? answer : null
	const shown = found ?? (answer === null && previous && 'rows' in previous ? previous : null)
	const foundElsewhere = useMemo(() => {
		const { root } = parseSearch(query)
		return (found?.rows ?? []).flatMap(row => {
			const live = loaded.get(row.id)
			return live && !titleShows(root, live.title) ? [live] : []
		})
	}, [found, loaded, query])
	const descriptionOf = useDescriptionsOf(foundElsewhere)
	const acceptedToo = found?.acceptedToo ?? 0
	// A server from before stories could close sends none
	const closedToo = found?.closedToo ?? 0
	return (
		<section
			aria-label='Search results'
			tabIndex={-1}
			className='flex min-w-0 flex-1 flex-col overflow-hidden bg-slate-900/30 focus:outline-none'
		>
			<div className='flex flex-wrap items-center gap-x-4 gap-y-1 border-b border-slate-700 px-3 py-2 text-xs text-slate-400'>
				<p role='status'>
					{answer === null && <span className='save-mark-saving'>Searching</span>}
					{answer && 'error' in answer && <span className='text-red-300'>{answer.error}</span>}
					{found && found.total > 0 && stories(found.total)}
					{found && found.total > found.rows.length && `, the first ${found.rows.length} shown`}
					{found && found.total === 0 && (
						<>
							{acceptedToo > 0 && closedToo > 0
								? 'Only accepted and closed stories match'
								: acceptedToo > 0
									? 'Only accepted stories match'
									: closedToo > 0
										? 'Only closed stories match'
										: 'No stories match'}{' '}
							<span className='text-slate-200 wrap-anywhere'>{query}</span>
						</>
					)}
				</p>
				{acceptedToo > 0 && (
					<button
						type='button'
						onClick={onIncludeDone}
						className='rounded font-semibold text-emerald-400 hover:text-emerald-300 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-slate-400'
					>
						Show {acceptedToo.toLocaleString('en')} accepted {acceptedToo === 1 ? 'story' : 'stories'}
						{found && found.total > 0 && ' too'}
					</button>
				)}
				{closedToo > 0 && (
					<button
						type='button'
						onClick={onOnlyClosed}
						className='rounded font-semibold text-slate-300 hover:text-slate-100 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-slate-400'
					>
						Show {closedToo.toLocaleString('en')} closed {closedToo === 1 ? 'story' : 'stories'}
					</button>
				)}
				{found && found.total === 0 && acceptedToo === 0 && closedToo === 0 && (
					<button
						type='button'
						onClick={onHelp}
						className='rounded underline decoration-slate-600 underline-offset-4 hover:text-slate-200 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-slate-400'
					>
						All searches
					</button>
				)}
			</div>
			{shown && shown.rows.length > 0 && (
				<ul
					aria-label='Stories found'
					data-lane
					// What was found before the last few letters: there to keep the page still, not to click
					inert={found === null}
					aria-hidden={found === null}
					className={cn('flex-1 overflow-y-auto transition-opacity', found === null && 'opacity-40')}
				>
					{shown.rows.map(row => {
						const live = loaded.get(row.id)
						const story = live ? { ...row, title: live.title, state: live.state } : row
						const why = found && !found.named.includes(row.id) ? whyFound(row, live) : null
						return (
							<li key={row.id} className='border-b border-slate-800'>
								<button
									type='button'
									data-stop={row.id}
									ref={button => {
										if (button && found && opened.current === row.id) {
											opened.current = null
											button.focus()
										}
									}}
									onClick={() => {
										opened.current = row.id
										onOpen(story)
									}}
									className='flex w-full items-baseline gap-2 px-3 py-2.5 text-left transition-colors hover:bg-slate-800 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-slate-400'
								>
									<span className='shrink-0 font-mono text-xs text-slate-400'>TR-{row.number}</span>
									<span className='min-w-0 flex-1'>
										<span className='block truncate text-sm text-slate-200'>{story.title}</span>
										<span className='mt-0.5 block text-xs text-slate-400'>
											{where(story, shown.named)}
											{why && `, ${why}`}
										</span>
									</span>
								</button>
							</li>
						)
					})}
				</ul>
			)}
		</section>
	)
}
