import { Maximize2, Plus } from 'lucide-react'
import { useState } from 'react'
import { useSubmit } from 'react-router'
import { jsonToFormData } from '~/utils/deserialise'
import type { AddStoryDestination } from './AddStoryDialog'

interface AddStoryRowProps {
	column: AddStoryDestination
	autoFocus?: boolean
	onAdded: (column: AddStoryDestination, storyId: string) => void
	/** Opens the full form with what is typed so far */
	onDetails: (column: AddStoryDestination, title: string) => void
}

// Tops each column, so where you type is where the story goes
export function AddStoryRow({ column, autoFocus, onAdded, onDetails }: AddStoryRowProps) {
	const submit = useSubmit()
	const [title, setTitle] = useState('')
	const label = column === 'current' ? 'Add a story to Current' : 'Add a story to the Icebox'

	const handleSubmit = (e: React.FormEvent<HTMLFormElement>) => {
		e.preventDefault()
		const trimmed = title.trim()
		if (!trimmed) return
		const id = crypto.randomUUID()
		// A fetcher per story, so adding several quickly never aborts one
		void submit(
			jsonToFormData({
				type: 'create',
				id,
				title: trimmed,
				storyType: 'feature',
				points: 'unestimated',
				iterationId: column === 'current' ? 'current' : 'null',
			}),
			{ method: 'POST', navigate: false, fetcherKey: `create-${id}` },
		)
		setTitle('')
		onAdded(column, id)
	}

	return (
		<form
			onSubmit={handleSubmit}
			className='flex h-11 shrink-0 items-center border-b border-slate-700 bg-slate-900 pr-1 transition-colors focus-within:bg-slate-800 focus-within:ring-1 focus-within:ring-inset focus-within:ring-blue-400'
		>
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
					className='h-full min-w-0 flex-1 bg-transparent text-base text-slate-100 placeholder-slate-400 focus:outline-none md:text-sm'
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
				onClick={() => {
					onDetails(column, title.trim())
					setTitle('')
				}}
				title='Add with details'
				aria-label={column === 'current' ? 'Add story to Current' : 'Add story to Icebox'}
				className='ml-1 inline-flex h-9 w-9 shrink-0 items-center justify-center rounded text-slate-500 transition-colors hover:bg-slate-700 hover:text-slate-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-400'
			>
				<Maximize2 aria-hidden className='h-3.5 w-3.5' />
			</button>
		</form>
	)
}
