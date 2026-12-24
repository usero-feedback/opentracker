import { Hourglass } from 'lucide-react'
import { cn } from '~/lib/utils'

/** How long finished work has waited for someone to accept it. The word is there because an hourglass alone reads as time left. */
export function WaitingMark({ id, days, isRelease }: { id: string; days: string; isRelease: boolean }) {
	return (
		<span
			// Above the card's link on My work, so the whole of it shows on hover
			className={cn(
				'relative ml-1 inline-flex shrink-0 items-center gap-1 whitespace-nowrap text-[11px] leading-5 tabular-nums',
				isRelease ? 'text-blue-200' : 'text-slate-400',
			)}
			title={`Waiting ${days} to be accepted`}
			data-testid='waited'
		>
			<Hourglass className='h-3 w-3' aria-hidden />
			<span id={id}>
				Waiting {days}
				<span className='sr-only'> to be accepted.</span>
			</span>
		</span>
	)
}
