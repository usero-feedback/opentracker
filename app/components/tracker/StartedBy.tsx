import { startedAgo, startedAgoLong } from '~/utils/agent-presence'

// "claude-laptop · 12m" under a story an agent started; a person's start shows nothing
export function StartedBy({ startedAt, startedBy }: { startedAt: Date; startedBy: string }) {
	const now = new Date()
	const label = `Started by ${startedBy} ${startedAgoLong(startedAt, now)}`
	return (
		<div
			className='flex items-center gap-1.5 mt-1 px-1 text-[11px] leading-4 text-sky-300'
			title={label}
			aria-label={label}
			data-testid='started-by'
			// The relative time in title and aria-label differs between server and client render
			suppressHydrationWarning
		>
			<span className='relative flex h-1.5 w-1.5 shrink-0' aria-hidden='true'>
				<span className='absolute inline-flex h-full w-full rounded-full bg-sky-400 opacity-60 motion-safe:animate-ping [animation-duration:2.4s]' />
				<span className='relative inline-flex h-1.5 w-1.5 rounded-full bg-sky-400' />
			</span>
			<span className='truncate font-medium'>{startedBy}</span>
			<span className='text-sky-300/50'>·</span>
			<span className='tabular-nums shrink-0' suppressHydrationWarning>
				{startedAgo(startedAt, now)}
			</span>
		</div>
	)
}
