import { X } from 'lucide-react'
import type { TrackerLoaderData } from './types'

/** One line for a link to a story this project no longer has, or never did. */
export function MissingStory({
	story: { number, existed },
	onDismiss,
}: {
	story: NonNullable<TrackerLoaderData['missingStory']>
	onDismiss: () => void
}) {
	const name = number === null ? 'That story' : `TR-${number}`
	return (
		<div
			role='status'
			className='flex items-center gap-2.5 border-b border-slate-700 bg-slate-800 px-3 py-2 text-sm text-slate-300 md:px-4'
		>
			<p className='min-w-0 flex-1'>
				{existed ? `${name} was deleted or moved to another project.` : `There is no ${name} in this project.`}
			</p>
			<button
				type='button'
				onClick={onDismiss}
				aria-label='Dismiss'
				className='-my-0.5 rounded p-0.5 text-slate-400 transition-colors hover:text-slate-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-400'
			>
				<X className='h-4 w-4' />
			</button>
		</div>
	)
}
