import { useState } from 'react'
import { Link, useFetcher } from 'react-router'
import { jsonToFormData } from '~/utils/deserialise'

// Fills the Icebox of a project with no stories: the only thing to do is write the first one
export function FirstStoryInput() {
	const fetcher = useFetcher()
	const [title, setTitle] = useState('')

	const handleSubmit = (e: React.FormEvent<HTMLFormElement>) => {
		e.preventDefault()
		const trimmed = title.trim()
		if (!trimmed) return
		fetcher.submit(
			jsonToFormData({
				type: 'create',
				id: crypto.randomUUID(),
				title: trimmed,
				storyType: 'feature',
				points: 'unestimated',
				iterationId: 'null',
			}),
			{ method: 'POST' },
		)
		setTitle('')
	}

	return (
		<div className='px-3 py-4'>
			<div className='w-full max-w-lg'>
				<form onSubmit={handleSubmit} className='flex gap-2'>
					<input
						value={title}
						onChange={e => setTitle(e.target.value)}
						placeholder='Add a story'
						aria-label='Add a story'
						autoFocus
						maxLength={500}
						className='h-12 min-w-0 flex-1 rounded-md border border-slate-700 bg-slate-900 px-4 text-sm text-slate-100 placeholder-slate-500 transition-colors focus:border-slate-400 focus:outline-none'
					/>
					<button
						type='submit'
						disabled={!title.trim()}
						className='h-12 shrink-0 rounded-md bg-slate-100 px-5 text-sm font-semibold text-slate-900 transition-colors hover:bg-white disabled:bg-slate-800 disabled:text-slate-500 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-300 focus-visible:ring-offset-2 focus-visible:ring-offset-slate-950'
					>
						Add
					</button>
				</form>
				<p className='mt-5 text-xs text-slate-500'>
					<Link
						to='/profile#api-keys'
						className='underline decoration-slate-700 underline-offset-4 transition-colors hover:text-slate-300 hover:decoration-slate-400'
					>
						Connect a coding agent
					</Link>
				</p>
			</div>
		</div>
	)
}
