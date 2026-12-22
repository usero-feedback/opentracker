import { OctagonX } from 'lucide-react'
import { useState } from 'react'
import { useFetcher } from 'react-router'
import { cn } from '~/lib/utils'
import { BLOCKED_REASON_MAX } from '~/utils/blocked'
import { formDataToJson, jsonToFormData } from '~/utils/deserialise'
import type { Story } from './types'

/** The saved reason, or the one being saved, so the card and the open story agree while it is in flight. */
export function useBlockedReason(story: Pick<Story, 'id' | 'blockedReason'>) {
	const fetcher = useFetcher({ key: `blocked-${story.id}` })
	const pending = fetcher.formData ? formDataToJson(fetcher.formData).reason : undefined
	const reason = typeof pending === 'string' || pending === null ? pending : story.blockedReason
	const setReason = (next: string | null) =>
		fetcher.submit(jsonToFormData({ type: 'setBlocked', storyId: story.id, reason: next }), { method: 'POST' })
	return { reason, setReason }
}

/** Accepting a blocked story asks first; true means go ahead. */
export function confirmAcceptBlocked(reason: string | null): boolean {
	return reason === null || confirm(`This story is blocked: ${reason}\n\nAccept it anyway?`)
}

export function BlockedMark({ reason }: { reason: string }) {
	return (
		<span
			className='inline-flex items-center gap-1 rounded-sm bg-red-600 px-1.5 py-0.5 text-[10px] font-semibold text-white'
			title={reason}
		>
			<OctagonX className='h-3 w-3' aria-hidden />
			Blocked
		</span>
	)
}

const bannerClass = 'flex items-center gap-2 px-3 py-2 border-b border-red-900/60 bg-red-950/40 border-l-2 border-l-red-500'

/** Read-only for viewers; the owner gets Unblock, and the reason opens the editor. */
export function BlockedBanner({ reason, onEdit, onUnblock }: { reason: string; onEdit?: () => void; onUnblock?: () => void }) {
	return (
		<div className={bannerClass}>
			<OctagonX className='h-4 w-4 shrink-0 text-red-400' aria-hidden />
			<span className='shrink-0 text-xs font-semibold text-red-300'>Blocked</span>
			{onEdit ? (
				<button
					type='button'
					onClick={onEdit}
					className='min-w-0 flex-1 break-words text-left text-xs text-red-100/90 hover:text-red-50 focus-visible:outline-none focus-visible:underline'
					title='Edit reason'
				>
					{reason}
				</button>
			) : (
				<span className='min-w-0 flex-1 text-xs text-red-100/90 break-words'>{reason}</span>
			)}
			{onUnblock && (
				<button
					type='button'
					onClick={onUnblock}
					className='shrink-0 rounded px-2 py-1 text-xs font-medium text-red-200 hover:bg-red-900/60 hover:text-white transition-colors'
				>
					Unblock
				</button>
			)}
		</div>
	)
}

export function BlockedForm({
	initial,
	onSave,
	onCancel,
}: {
	initial: string
	onSave: (reason: string) => void
	onCancel: () => void
}) {
	const [value, setValue] = useState(initial)
	const trimmed = value.trim()
	return (
		<form
			className={bannerClass}
			onSubmit={e => {
				e.preventDefault()
				if (trimmed) onSave(trimmed)
			}}
		>
			<OctagonX className='h-4 w-4 shrink-0 text-red-400' aria-hidden />
			<input
				autoFocus
				value={value}
				onChange={e => setValue(e.target.value)}
				onKeyDown={e => {
					if (e.key !== 'Escape') return
					// Close the editor, not the whole story
					e.preventDefault()
					e.stopPropagation()
					onCancel()
				}}
				maxLength={BLOCKED_REASON_MAX}
				placeholder='What is blocking it?'
				aria-label='Blocked reason'
				className='min-w-0 flex-1 rounded border border-red-400/60 bg-slate-900/70 px-2 py-1 text-xs text-slate-100 placeholder:text-slate-500 focus:border-red-500 focus:outline-none'
			/>
			<button
				type='submit'
				disabled={!trimmed}
				className={cn(
					'shrink-0 rounded px-2.5 py-1 text-xs font-medium transition-colors',
					trimmed ? 'bg-red-600 text-white hover:bg-red-500' : 'bg-slate-700 text-slate-500 cursor-not-allowed',
				)}
			>
				{initial ? 'Save' : 'Block'}
			</button>
			<button
				type='button'
				onClick={onCancel}
				className='shrink-0 rounded px-2 py-1 text-xs text-slate-300 hover:bg-slate-700 transition-colors'
			>
				Cancel
			</button>
		</form>
	)
}
