import { Check } from 'lucide-react'
import { cn } from '~/lib/utils'
import type { SaveStatus } from './use-autosave-field'

/** A field's quiet save state: "Saved" fades out on its own, "Not saved" stays until the next edit. */
export function SaveMark({
	status,
	error,
	field,
	draft = false,
	className,
}: {
	status: SaveStatus
	error: string | null
	field: string
	/** The field shows text kept on this device, not what is saved */
	draft?: boolean
	className?: string
}) {
	if (draft && status !== 'saving') {
		return (
			<span
				role='status'
				className={cn('inline-flex h-4 shrink-0 items-center text-[11px] leading-none text-slate-400', className)}
			>
				<span className='sr-only'>{field} </span>
				Draft
			</span>
		)
	}
	return (
		<span role='status' className={cn('inline-flex h-4 shrink-0 items-center text-[11px] leading-none', className)}>
			{status === 'saving' && <span className='save-mark-saving text-slate-500'>Saving</span>}
			{status === 'saved' && (
				<span className='save-mark-saved inline-flex items-center gap-1 text-emerald-400/90'>
					<Check className='h-3 w-3' aria-hidden />
					<span className='sr-only'>{field} </span>
					Saved
				</span>
			)}
			{status === 'error' && (
				<span className='text-red-300' title={error ?? undefined}>
					<span className='sr-only'>{field} </span>
					Not saved
				</span>
			)}
		</span>
	)
}
