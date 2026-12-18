import type { ReactNode } from 'react'

const action =
	'-my-1 rounded px-1.5 py-1 font-medium transition-colors hover:bg-slate-700 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-slate-400'

/** Under a draft whose saved text someone else changed: what is saved now, and which of the two to keep. */
export function DraftNote({
	field,
	onSaveDraft,
	onUseSaved,
	children,
}: {
	field: string
	onSaveDraft: () => void
	onUseSaved: () => void
	/** The text saved now */
	children: ReactNode
}) {
	return (
		<div
			role='group'
			aria-label={`${field} draft`}
			// Neither closes the card nor drags it
			onClick={e => e.stopPropagation()}
			onPointerDown={e => e.stopPropagation()}
			onTouchStart={e => e.stopPropagation()}
			className='mt-1.5 rounded border border-slate-700 bg-slate-900/60 text-xs text-slate-300'
		>
			<div className='flex items-center gap-1 border-b border-slate-700 py-1.5 pl-3 pr-1.5'>
				<span className='flex-1 text-slate-400'>Saved now</span>
				<button type='button' onClick={onUseSaved} className={`${action} text-slate-200`}>
					Use this
				</button>
				<button type='button' onClick={onSaveDraft} className={`${action} text-blue-300`}>
					Save draft
				</button>
			</div>
			<div className='max-h-40 overflow-y-auto px-3 py-2 select-text'>{children}</div>
		</div>
	)
}
