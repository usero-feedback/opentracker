import { Hourglass } from 'lucide-react'
import { cn } from '~/lib/utils'

interface WaitingMarkProps {
	/** Names the full text, for the card's aria-describedby */
	id: string
	days: string
	/** An Accept button on the card says what it waits for; without one the mark does */
	hasAccept: boolean
	isRelease: boolean
}

/** How long finished work has waited for someone to accept it. The word is there because an hourglass alone reads as time left. */
export function WaitingMark({ id, days, hasAccept, isRelease }: WaitingMarkProps) {
	return (
		<span
			// Above the card's link on My work, so the whole of it shows on hover
			className={cn(
				'relative ml-1 inline-flex items-start gap-1 text-[11px] leading-4 tabular-nums',
				hasAccept && 'shrink-0 whitespace-nowrap',
				isRelease ? 'text-blue-200' : 'text-slate-400',
			)}
			title={`Waiting ${days} to be accepted`}
			data-testid='waited'
		>
			<Hourglass className='mt-0.5 h-3 w-3 shrink-0' aria-hidden />
			<span id={id} className='text-balance'>
				Waiting {days}
				<span className={hasAccept ? 'sr-only' : undefined}> to be accepted</span>
			</span>
		</span>
	)
}
