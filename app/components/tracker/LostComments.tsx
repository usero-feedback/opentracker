import { Check, Copy, X } from 'lucide-react'
import { useState } from 'react'
import { clearDraft } from '~/utils/story-drafts'
import { sentComments, useLostComments } from './sent-comments'

const iconButton =
	'rounded p-0.5 text-slate-400 transition-colors hover:text-slate-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-400'

/** The text of comments whose story went while they were being saved, to copy before letting go of it. */
export function LostComments({ projectId }: { projectId: string }) {
	const lost = useLostComments(projectId)
	const [copiedId, setCopiedId] = useState<string | null>(null)
	const copy = async (id: string, text: string) => {
		await navigator.clipboard.writeText(text)
		setCopiedId(id)
		setTimeout(() => setCopiedId(current => (current === id ? null : current)), 1600)
	}
	return lost.map(({ storyId, storyNumber, userId, comment: { id, content } }) => (
		<div
			key={id}
			role='status'
			className='flex items-start gap-2.5 border-b border-slate-700 bg-slate-800 px-3 py-2 text-sm text-slate-300 md:px-4'
		>
			<div className='min-w-0 flex-1'>
				<p>{`TR-${storyNumber} was deleted or moved to another project. Your comment was not saved.`}</p>
				<p className='mt-1 max-h-40 overflow-y-auto whitespace-pre-wrap text-slate-100 select-text wrap-anywhere'>{content}</p>
			</div>
			<button type='button' onClick={() => void copy(id, content)} aria-label='Copy comment' className={iconButton}>
				{copiedId === id ? <Check className='h-4 w-4 text-emerald-400' /> : <Copy className='h-4 w-4' />}
			</button>
			<button
				type='button'
				onClick={() => {
					clearDraft(storyId, `post:${id}`, userId)
					sentComments.forget([id])
				}}
				aria-label='Dismiss'
				className={iconButton}
			>
				<X className='h-4 w-4' />
			</button>
		</div>
	))
}
