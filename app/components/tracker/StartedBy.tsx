import { cn } from '~/lib/utils'
import { startedAgo, startedAgoLong, startedByNames, startedByText } from '~/utils/agent-presence'

interface StartedByProps {
	/** Names the full text, for the card's aria-describedby */
	id: string
	startedAt: Date
	agent: string
	/** null for the public, and when an import can't tell */
	person: string | null
	/** The person's */
	email: string | null
	/** An open story has room for the whole line */
	isOpen?: boolean
}

// "will · Claude Code · 12m" under a story an agent started; a person's start shows nothing
export function StartedBy({ id, startedAt, agent, person, email, isOpen }: StartedByProps) {
	const now = new Date()
	const names = startedByNames(person, agent)
	const label = `Started by ${startedByText(person, email, agent)} ${startedAgoLong(startedAt, now)}`
	return (
		<div
			// Above the card's link on My work, so the full text shows on hover; only as wide as the text, so the rest stays link
			className='relative mt-1 w-fit max-w-full px-1 text-[11px] leading-4 text-sky-300'
			title={label}
			data-testid='started-by'
			// The relative time differs between server and client render
			suppressHydrationWarning
		>
			<span id={id} className='sr-only' suppressHydrationWarning>
				{label}.
			</span>
			<div className='flex items-start gap-1.5' aria-hidden='true'>
				<span className='relative mt-[5px] flex h-1.5 w-1.5 shrink-0'>
					<span className='absolute inline-flex h-full w-full rounded-full bg-sky-400 opacity-60 motion-safe:animate-ping [animation-duration:2.4s]' />
					<span className='relative inline-flex h-1.5 w-1.5 rounded-full bg-sky-400' />
				</span>
				{/* One line, cut from the end so the agent goes before the person, until the card is open or has the keyboard's focus */}
				<span
					className={cn(
						'min-w-0 wrap-anywhere',
						!isOpen && 'truncate group-focus-visible:whitespace-normal group-has-[a:focus-visible]:whitespace-normal',
					)}
				>
					<bdi className='font-medium'>{names.lead}</bdi>
					{names.agent !== null && <span className='text-slate-400'> · {names.agent}</span>}
				</span>
				<span className='shrink-0 self-end tabular-nums text-slate-400' suppressHydrationWarning>
					· {startedAgo(startedAt, now)}
				</span>
			</div>
		</div>
	)
}
