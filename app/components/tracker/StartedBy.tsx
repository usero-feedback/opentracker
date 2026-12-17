import { cn } from '~/lib/utils'
import { startedAgo, startedAgoLong } from '~/utils/agent-presence'

// "claude-laptop · 12m" under a started story; a person's start shows only the time
export function StartedBy({ startedAt, startedBy }: { startedAt: Date; startedBy: string | null }) {
	const now = new Date()
	const ago = startedAgo(startedAt, now)
	const label = `Started ${startedBy ? `by ${startedBy} ` : ''}${startedAgoLong(startedAt, now)}`
	return (
		<div
			className={cn('flex items-center gap-1.5 mt-1 px-1 text-[11px] leading-4', startedBy ? 'text-sky-300' : 'text-slate-400')}
			title={label}
			aria-label={label}
			data-testid='started-by'
			// The relative time in title and aria-label differs between server and client render
			suppressHydrationWarning
		>
			<span className='relative flex h-1.5 w-1.5 shrink-0' aria-hidden='true'>
				{startedBy && (
					<span className='absolute inline-flex h-full w-full rounded-full bg-sky-400 opacity-60 motion-safe:animate-ping [animation-duration:2.4s]' />
				)}
				<span className={cn('relative inline-flex h-1.5 w-1.5 rounded-full', startedBy ? 'bg-sky-400' : 'bg-slate-500')} />
			</span>
			{startedBy && <span className='truncate font-medium'>{startedBy}</span>}
			{startedBy && <span className='text-sky-300/50'>·</span>}
			<span className='tabular-nums shrink-0' suppressHydrationWarning>
				{ago}
			</span>
		</div>
	)
}
