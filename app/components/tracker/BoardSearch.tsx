import { useCallback, useEffect, useId, useMemo, useRef, useState, type RefObject } from 'react'
import { useFetcher, useParams } from 'react-router'
import { Search, X } from 'lucide-react'
import type { FoundStories } from '~/routes/tracker.$projectId_.search'
import { isComposing, matchesShortcut } from '~/hooks/use-keyboard-shortcut'
import { cn } from '~/lib/utils'
import { isSearch, parseSearch, SEARCH_MAX } from '~/utils/search-query'
import type { SearchRow } from '~/utils/story-search.server'
import { CommandList, comboboxProps, type Command } from './CommandList'
import { guessed } from './command-rows'
import { stateLook } from './constants'
import { SearchExamples } from './SearchHelp'
import { foundIn, titleShows } from './search-match'
import { useDescriptionsOf } from './use-description'
import type { Label, Story } from './types'

const TYPING_MS = 250

export interface BoardSearch {
	/** What is in the box */
	text: string
	type: (text: string) => void
	/** Searches now, without waiting for a pause in typing */
	submit: () => void
	/** Looks for what is in the box now, for the list; again if that failed */
	lookNow: () => void
	/** Puts this in the box and searches for it */
	run: (text: string) => void
	/** The same, on the results page */
	showAll: (text: string) => void
	clear: () => void
	/** The search whose results page is on screen; null shows the board */
	query: string | null
	/** There is something to look for, there or in the list under the box */
	isSearching: boolean
	/** null until the server has answered this query */
	answer: FoundStories | null
	/** What the last search of this run found, to show dimmed until there is an answer */
	previous: FoundStories | null
	/** The story last opened from these results, so Back returns to its row */
	opened: RefObject<string | null>
}

/**
 * The board's search box, a pause behind what is typed. The query lives in the URL, which shows the results page.
 * With room for a list under the box, what is typed is only looked for, until that page is asked for.
 */
export function useBoardSearch(
	query: string,
	setQuery: (query: string) => void,
	openStory: number | null,
	hasList: boolean,
): BoardSearch {
	const { projectId } = useParams()
	const [text, setText] = useState(query)
	/** What the list looks for */
	const [listed, setListed] = useState('')
	const timer = useRef<ReturnType<typeof setTimeout>>(undefined)
	const sent = useRef(query)
	useEffect(() => () => clearTimeout(timer.current), [])
	// Back, Forward and opening a story change the URL without the box
	useEffect(() => {
		if (query === sent.current) return
		sent.current = query
		clearTimeout(timer.current)
		setText(query)
		setListed('')
	}, [query])

	// A story opened mid-typing stays open: what was typed is dropped, not searched for over it
	const latestQuery = useRef(query)
	latestQuery.current = query
	useEffect(() => {
		if (openStory === null) return
		clearTimeout(timer.current)
		setText(latestQuery.current)
		setListed('')
	}, [openStory])

	const search = (next: string) => {
		clearTimeout(timer.current)
		sent.current = next.trim()
		setListed('')
		setQuery(next.trim())
	}
	// Once its page is open, typing on changes that
	const isListing = hasList && !isSearch(query)
	const look = (next: string) => {
		if (!isListing) return search(next)
		clearTimeout(timer.current)
		setListed(next.trim())
	}

	const fetcher = useFetcher<FoundStories>()
	const load = useRef(fetcher.load)
	load.current = fetcher.load
	const showsPage = isSearch(query)
	const asked = showsPage ? query : listed
	const searching = isSearch(asked)
	const ask = useCallback(
		() =>
			void load.current(`/tracker/${projectId}/search?${new URLSearchParams({ q: asked, closed: '1', near: '1' }).toString()}`),
		[projectId, asked],
	)
	useEffect(() => {
		if (searching) ask()
	}, [searching, ask])
	// A board left in another tab may have changed since
	useEffect(() => {
		if (!showsPage) return
		const onVisible = () => document.visibilityState === 'visible' && ask()
		document.addEventListener('visibilitychange', onVisible)
		return () => document.removeEventListener('visibilitychange', onVisible)
	}, [showsPage, ask])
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
		if (!showsPage) return
		const onKeyDown = (e: KeyboardEvent) => {
			if (matchesShortcut(e, 'Escape')) escape.current()
		}
		window.addEventListener('keydown', onKeyDown)
		return () => window.removeEventListener('keydown', onKeyDown)
	}, [showsPage])
	const opened = useRef<string | null>(null)

	const answer = text.trim() === asked && fetcher.data?.query === asked ? fetcher.data : null
	const previous = fetcher.data && fetcher.data !== spent && 'rows' in fetcher.data ? fetcher.data : null

	return {
		text,
		type: next => {
			setText(next)
			opened.current = null
			clearTimeout(timer.current)
			if (next.trim() === '') search('')
			else timer.current = setTimeout(() => look(next), TYPING_MS)
		},
		// The same search again is a retry
		submit: () => (showsPage && text.trim() === query ? ask() : search(text)),
		lookNow: () => {
			clearTimeout(timer.current)
			if (text.trim() !== listed) setListed(text.trim())
			else if (answer && 'error' in answer) ask()
		},
		run: next => {
			setText(next)
			opened.current = null
			look(next)
		},
		showAll: next => {
			setText(next)
			opened.current = null
			search(next)
		},
		clear,
		query: showsPage ? query : null,
		isSearching: searching,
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
	command,
	onEnter,
	onLeave,
}: {
	search: BoardSearch
	inputRef: RefObject<HTMLInputElement | null>
	labels: readonly Label[]
	/** On a phone it opens over the board's top bar; elsewhere it is always there */
	open: boolean
	onOpenChange: (open: boolean) => void
	onHelp: () => void
	/** The list under the box; none on a phone */
	command?: Command | null
	/** The box got the focus, from here. Not on a phone */
	onEnter?: (from: Element | null) => void
	/** Esc in an empty box */
	onLeave?: () => void
}) {
	const [focused, setFocused] = useState(false)
	const listId = useId()
	const isShown = open || search.text !== ''
	return (
		<form
			role='search'
			onSubmit={e => {
				e.preventDefault()
				if (command) return command.submit()
				search.submit()
				// Puts a phone's keyboard away, so the results show
				if (window.matchMedia('(pointer: coarse)').matches) inputRef.current?.blur()
			}}
			onFocus={e => {
				setFocused(true)
				if (command && !e.currentTarget.contains(e.relatedTarget)) onEnter?.(e.relatedTarget)
			}}
			onBlur={e => {
				if (e.currentTarget.contains(e.relatedTarget)) return
				// The window went to the back, and the box still has the focus in it
				if (command && document.activeElement === e.target) return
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
					onChange={e => {
						command?.open()
						search.type(e.target.value)
					}}
					onClick={command?.open}
					{...(command && comboboxProps(listId, command))}
					onKeyDown={e => {
						if (isComposing(e.nativeEvent)) return
						if (command?.isOpen && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
							e.preventDefault()
							return command.step(e.key === 'ArrowDown' ? 1 : -1)
						}
						if (e.key !== 'Escape') return
						// Not for the story open behind the list too
						if (command) e.preventDefault()
						if (search.text !== '') return search.clear()
						e.currentTarget.blur()
						if (command) onLeave?.()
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
			{command?.isOpen && <CommandList id={listId} command={command} />}
			{!command && focused && search.text === '' && (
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
	onIncludeDone: (query: string) => void
	onOnlyClosed: (query: string) => void
	onHelp: () => void
}) {
	const { answer, previous, opened } = search
	const { id } = parseSearch(query)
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
	const exact = answer && 'rows' in answer ? answer : null
	const near = exact?.near && exact.near.rows.length > 0 ? exact.near : null
	// Guesses, when there is nothing else, each explained by the search that found it
	const found = useMemo(() => (near ? { ...near, named: [], near: null } : exact), [near, exact])
	const old = answer === null && previous && 'rows' in previous ? previous : null
	const shown = found ?? (old?.near && old.near.rows.length > 0 ? { ...old.near, named: [] } : old)
	const { root } = useMemo(() => parseSearch(near?.query ?? query), [near, query])
	const foundElsewhere = useMemo(() => {
		return (found?.rows ?? []).flatMap(row => {
			const live = loaded.get(row.id)
			return live && !titleShows(root, live.title) ? [live] : []
		})
	}, [found, loaded, root])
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
					{near && (
						<>
							Nothing for {guessed(near.replaced).typed}. Showing{' '}
							<span className='text-slate-200 wrap-anywhere'>{guessed(near.replaced).searched}</span>.
						</>
					)}
					{found && !near && found.total > 0 && stories(found.total)}
					{found &&
						found.total > found.rows.length &&
						(near
							? ` The first ${found.rows.length} of ${found.total.toLocaleString('en')}.`
							: `, the first ${found.rows.length} shown`)}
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
						onClick={() => onIncludeDone(near?.query ?? query)}
						className='rounded font-semibold text-emerald-400 hover:text-emerald-300 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-slate-400'
					>
						Show {acceptedToo.toLocaleString('en')} accepted {acceptedToo === 1 ? 'story' : 'stories'}
						{found && found.total > 0 && ' too'}
					</button>
				)}
				{closedToo > 0 && (
					<button
						type='button'
						onClick={() => onOnlyClosed(near?.query ?? query)}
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
									className='flex w-full items-baseline gap-2 px-3 py-2.5 text-left transition-colors hover:bg-slate-800 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-slate-400 data-ringed:ring-1 data-ringed:ring-inset data-ringed:ring-slate-400'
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
