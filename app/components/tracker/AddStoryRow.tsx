import { Maximize2, Plus } from 'lucide-react'
import { useCallback, useEffect, useState } from 'react'
import { useFetcher, useSubmit } from 'react-router'
import { jsonToFormData } from '~/utils/deserialise'
import type { AddStoryDestination } from './AddStoryDialog'
import { createFetcherKey, type NewStoryForm } from './new-story'

interface AddStoryRowProps {
	column: AddStoryDestination
	autoFocus?: boolean
	/** `saved` settles once the board has reloaded with the story, or the save failed */
	onAdded: (column: AddStoryDestination, story: NewStoryForm, saved: Promise<void>) => void
	/** Opens the full form with what is typed so far; `clear` empties the row once that form adds the story */
	onDetails: (column: AddStoryDestination, title: string, clear: () => void) => void
}

interface SentStory {
	id: string
	title: string
}

// Renders nothing; a mounted useFetcher is what keeps a create's answer once it is done
function SentStoryResult({ story, onDone }: { story: SentStory; onDone: (story: SentStory, failed: boolean) => void }) {
	const { state, data } = useFetcher<{ error?: string }>({ key: createFetcherKey(story.id) })
	useEffect(() => {
		if (state === 'idle' && data !== undefined) onDone(story, data.error !== undefined)
	}, [state, data, story, onDone])
	return null
}

// Tops each column, so where you type is where the story goes
export function AddStoryRow({ column, autoFocus, onAdded, onDetails }: AddStoryRowProps) {
	const submit = useSubmit()
	const [title, setTitle] = useState('')
	const [sent, setSent] = useState<SentStory[]>([])
	// Titles that failed to save go back in the row, one at a time so none replaces what is being typed
	const [unsaved, setUnsaved] = useState<string[]>([])
	const handleDone = useCallback((story: SentStory, failed: boolean) => {
		setSent(prev => prev.filter(s => s.id !== story.id))
		if (failed) setUnsaved(prev => [...prev, story.title])
	}, [])
	useEffect(() => {
		if (title !== '' || unsaved.length === 0) return
		setTitle(unsaved[0])
		setUnsaved(unsaved.slice(1))
	}, [title, unsaved])
	const label = column === 'current' ? 'Add a story to Current' : 'Add a story to the Icebox'

	const handleSubmit = (e: React.FormEvent<HTMLFormElement>) => {
		e.preventDefault()
		const trimmed = title.trim()
		if (!trimmed) return
		const story: NewStoryForm = {
			type: 'create',
			id: crypto.randomUUID(),
			title: trimmed,
			storyType: 'feature',
			points: 'unestimated',
			iterationId: column === 'current' ? 'current' : 'null',
		}
		const saved = submit(jsonToFormData(story), { method: 'POST', navigate: false, fetcherKey: createFetcherKey(story.id) })
		setSent(prev => [...prev, { id: story.id, title: trimmed }])
		setTitle('')
		onAdded(column, story, saved)
	}

	return (
		<form
			onSubmit={handleSubmit}
			className='flex h-11 shrink-0 items-center border-b border-slate-700 bg-slate-900 pr-1 transition-colors focus-within:bg-slate-800 focus-within:ring-1 focus-within:ring-inset focus-within:ring-blue-400'
		>
			{sent.map(story => (
				<SentStoryResult key={story.id} story={story} onDone={handleDone} />
			))}
			<label className='flex h-full min-w-0 flex-1 cursor-text items-center gap-3 pl-3'>
				<Plus aria-hidden className='h-4 w-4 shrink-0 text-slate-400' />
				<input
					value={title}
					onChange={e => setTitle(e.target.value)}
					onKeyDown={e => {
						if (e.key === 'Escape') e.currentTarget.blur()
					}}
					placeholder={label}
					aria-label={label}
					autoFocus={autoFocus}
					maxLength={500}
					autoComplete='off'
					enterKeyHint='done'
					className='h-full min-w-0 flex-1 bg-transparent text-base text-slate-100 placeholder:text-slate-400 focus:outline-none md:text-sm'
				/>
			</label>
			{title.trim() && (
				<button
					type='submit'
					className='h-8 shrink-0 rounded bg-blue-600 px-3 text-xs font-medium text-white transition-colors hover:bg-blue-500 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-300'
				>
					Add
				</button>
			)}
			<button
				type='button'
				onClick={() => onDetails(column, title.trim(), () => setTitle(''))}
				title='Add with details'
				aria-label={column === 'current' ? 'Add story to Current' : 'Add story to Icebox'}
				className='ml-1 inline-flex h-9 w-9 shrink-0 items-center justify-center rounded text-slate-500 transition-colors hover:bg-slate-700 hover:text-slate-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-400'
			>
				<Maximize2 aria-hidden className='h-3.5 w-3.5' />
			</button>
		</form>
	)
}
