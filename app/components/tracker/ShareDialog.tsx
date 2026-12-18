import { useState } from 'react'
import { useFetcher } from 'react-router'
import { Check, Copy } from 'lucide-react'
import { cn } from '~/lib/utils'
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '~/components/ui/dialog'
import { formDataToJson, jsonToFormData } from '~/utils/deserialise'

const SHARE_FETCHER_KEY = 'set-public'

/** The saved value, or the one being saved, so the sidebar and dialog agree while it is in flight. */
export function usePublicBoard(saved: boolean) {
	const fetcher = useFetcher({ key: SHARE_FETCHER_KEY })
	const pending = fetcher.formData ? formDataToJson(fetcher.formData).isPublic : undefined
	const isPublic = typeof pending === 'boolean' ? pending : saved
	const setPublic = (value: boolean) => fetcher.submit(jsonToFormData({ type: 'setPublic', isPublic: value }), { method: 'POST' })
	return { isPublic, setPublic }
}

interface ShareDialogProps {
	open: boolean
	onOpenChange: (open: boolean) => void
	isPublic: boolean
	url: string
}

export function ShareDialog({ open, onOpenChange, isPublic: saved, url }: ShareDialogProps) {
	const { isPublic, setPublic } = usePublicBoard(saved)
	const [copied, setCopied] = useState(false)

	const copy = async () => {
		await navigator.clipboard.writeText(url)
		setCopied(true)
		setTimeout(() => setCopied(false), 1600)
	}

	return (
		<Dialog open={open} onOpenChange={onOpenChange}>
			<DialogContent
				aria-describedby={undefined}
				className='w-[calc(100%-2rem)] max-w-md bg-slate-900 border-slate-700 text-slate-200 font-["JetBrains_Mono",_"SF_Mono",_monospace]'
			>
				<DialogHeader className='text-left'>
					<DialogTitle className='text-base text-slate-100'>Sharing</DialogTitle>
				</DialogHeader>

				<div className='flex items-start gap-4'>
					<div className='flex-1 min-w-0'>
						<label htmlFor='public-board' className='block text-sm text-slate-100 cursor-pointer'>
							Public project
						</label>
						<p id='public-board-hint' className='mt-1 text-xs text-slate-400 leading-relaxed'>
							Anyone with the link can view it. Only members can make changes.
						</p>
					</div>
					<button
						id='public-board'
						type='button'
						role='switch'
						aria-checked={isPublic}
						aria-describedby='public-board-hint'
						onClick={() => setPublic(!isPublic)}
						className={cn(
							'relative mt-0.5 h-6 w-11 shrink-0 rounded-full border transition-colors duration-200',
							'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400/60 focus-visible:ring-offset-2 focus-visible:ring-offset-slate-900',
							isPublic ? 'bg-emerald-500 border-emerald-400' : 'bg-slate-700 border-slate-600',
						)}
					>
						<span
							className={cn(
								'absolute top-0.5 left-0.5 h-[18px] w-[18px] rounded-full bg-white shadow transition-transform duration-200 motion-reduce:transition-none',
								isPublic && 'translate-x-5',
							)}
						/>
					</button>
				</div>

				{isPublic && (
					<div className='flex items-stretch gap-2'>
						<input
							readOnly
							value={url}
							aria-label='Public link'
							onFocus={e => e.currentTarget.select()}
							className='flex-1 min-w-0 h-9 px-2.5 text-xs rounded-md bg-slate-800 border border-slate-700 text-slate-300 focus:outline-none focus:border-slate-500'
						/>
						<button
							type='button'
							onClick={copy}
							className='inline-flex items-center gap-1.5 h-9 px-3 text-xs font-medium rounded-md bg-slate-100 text-slate-900 hover:bg-white transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-400'
						>
							{copied ? <Check className='h-3.5 w-3.5 text-emerald-600' /> : <Copy className='h-3.5 w-3.5' />}
							<span aria-live='polite'>{copied ? 'Copied' : 'Copy link'}</span>
						</button>
					</div>
				)}
			</DialogContent>
		</Dialog>
	)
}
