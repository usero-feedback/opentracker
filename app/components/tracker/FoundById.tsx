import { useEffect, useRef } from 'react'
import { useFetcher, useParams } from 'react-router'
import type { FoundStories, FoundStory } from '~/routes/tracker.$projectId_.find'
import { idInSearch } from '~/utils/pivotal-id'
import type { Story } from './types'

const TYPING_MS = 150
const NONE: FoundStory[] = []

/** The stories a search for an id names, anywhere in the project; none for a search for text. */
export function useFoundById(search: string): FoundStory[] {
	const { projectId } = useParams()
	const fetcher = useFetcher<FoundStories>()
	const id = idInSearch(search)
	const load = useRef(fetcher.load)
	load.current = fetcher.load
	useEffect(() => {
		if (id === null) return
		const timer = setTimeout(() => void load.current(`/tracker/${projectId}/find?id=${id}`), TYPING_MS)
		return () => clearTimeout(timer)
	}, [projectId, id])
	return id !== null && fetcher.data?.id === id ? fetcher.data.stories : NONE
}

/** Nothing to add when the list below holds just the one story the id names. */
export function foundOutside(found: FoundStory[], listed: readonly Story[]): FoundStory[] {
	return found.length === 1 && listed.length === 1 && listed[0].id === found[0].id ? NONE : found
}

const placeOf = (state: string) =>
	state === 'accepted' ? 'Done' : state === 'unscheduled' ? 'the Icebox' : 'Current\u00a0/\u00a0Backlog'

/** Stories a search found by id, each opening where it lives on the board. */
export function FoundById({
	search,
	stories,
	onOpen,
}: {
	search: string
	stories: FoundStory[]
	onOpen: (story: FoundStory) => void
}) {
	if (stories.length === 0) return null
	const id = idInSearch(search)
	const why = (story: FoundStory) =>
		// Its number here is on the row already
		story.number === Number(id) ? `In ${placeOf(story.state)}` : `Was Pivotal ${id}, now in ${placeOf(story.state)}`
	return (
		<ul aria-label='Found by id' className='border-b border-slate-700'>
			{stories.map(story => (
				<li key={story.id}>
					<button
						type='button'
						onClick={() => onOpen(story)}
						className='flex w-full items-baseline gap-2 px-3 py-2.5 text-left transition-colors hover:bg-slate-800 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-slate-400'
					>
						<span className='shrink-0 font-mono text-xs text-slate-400'>TR-{story.number}</span>
						<span className='min-w-0 flex-1'>
							<span className='block truncate text-sm text-slate-200'>{story.title}</span>
							<span className='mt-0.5 block text-xs text-slate-400'>{why(story)}</span>
						</span>
					</button>
				</li>
			))}
		</ul>
	)
}
