import { X } from 'lucide-react'
import { useState } from 'react'
import { REJECTION_REASON_MAX } from '~/utils/rejection'

// Opens on Reject: Enter rejects (an empty box rejects without a reason), Esc cancels
export function RejectReason({ onReject, onCancel }: { onReject: (reason: string) => void; onCancel: () => void }) {
	const [reason, setReason] = useState('')
	return (
		<form
			data-reject
			className='flex items-center gap-1.5 px-3 pb-2 -mt-0.5 animate-in fade-in slide-in-from-top-1 duration-150'
			onSubmit={e => {
				e.preventDefault()
				onReject(reason.trim())
			}}
			onClick={e => e.stopPropagation()}
			onPointerDown={e => e.stopPropagation()}
			onKeyDown={e => e.stopPropagation()}
		>
			<input
				autoFocus
				value={reason}
				onChange={e => setReason(e.target.value)}
				onKeyDown={e => {
					if (e.key !== 'Escape') return
					e.preventDefault()
					onCancel()
				}}
				maxLength={REJECTION_REASON_MAX}
				placeholder='Reason (optional)'
				aria-label='Reason for rejecting'
				enterKeyHint='send'
				className='flex-1 min-w-0 h-8 px-2 text-base sm:text-xs rounded bg-slate-900/70 border border-field text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-slate-400'
			/>
			<button
				type='submit'
				className='h-8 px-3 text-xs font-medium rounded bg-red-600 hover:bg-red-500 text-white transition-colors'
			>
				Reject
			</button>
			<button
				type='button'
				onClick={onCancel}
				className='h-8 w-8 inline-flex items-center justify-center rounded text-slate-400 hover:text-slate-100 hover:bg-slate-700 transition-colors'
				aria-label='Cancel reject'
			>
				<X className='h-3.5 w-3.5' />
			</button>
		</form>
	)
}
