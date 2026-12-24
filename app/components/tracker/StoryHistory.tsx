import { useEffect, useRef, useState } from 'react'
import { useFetcher, useParams } from 'react-router'
import { ChevronRight, Loader2, Undo2 } from 'lucide-react'
import { cn } from '~/lib/utils'
import { startedAgo, startedByNames, startedByText } from '~/utils/agent-presence'
import { jsonToFormData } from '~/utils/deserialise'
import { nameTooltip } from '~/utils/person-name'
import type { HistoryAnswer } from '~/routes/tracker.$projectId_.history'
import { lineDiff } from '~/utils/line-diff'
import type { HistoryData, HistoryEntry } from '~/utils/story-events.server'
import { describeChange, type ChangeDetail } from './history-text'

const PAGE = 50

function TextChange({ from, to }: { from: string | null; to: string | null }) {
	return (
		<div className='space-y-1 text-xs leading-5 break-words'>
			{from && (
				<p className='text-slate-400 line-through decoration-red-400/60'>
					<span className='sr-only'>Before: </span>
					{from}
				</p>
			)}
			{to && (
				<p className='text-slate-100'>
					<span className='sr-only'>After: </span>
					{to}
				</p>
			)}
		</div>
	)
}

function LinesChange({ from, to }: { from: string | null; to: string | null }) {
	const lines = lineDiff(from ?? '', to ?? '')
	return (
		<div className='overflow-x-auto rounded border border-slate-700/80 bg-slate-900/60 py-1 font-mono text-[11px] leading-[18px]'>
			{lines.map((line, i) =>
				line.kind === 'gap' ? (
					<div key={i} className='px-2 text-slate-500 select-none'>
						{line.count === 1 ? '1 unchanged line' : `${line.count} unchanged lines`}
					</div>
				) : (
					<div
						key={i}
						className={cn(
							'flex gap-2 px-2 whitespace-pre-wrap break-words',
							line.kind === 'removed' && 'bg-red-500/10 text-red-200/90',
							line.kind === 'added' && 'bg-emerald-500/10 text-emerald-200',
							line.kind === 'same' && 'text-slate-400',
						)}
					>
						<span
							className={cn('w-2 shrink-0 select-none', line.kind === 'removed' ? 'text-red-400/80' : 'text-emerald-400/80')}
							aria-hidden
						>
							{line.kind === 'removed' ? '−' : line.kind === 'added' ? '+' : ''}
						</span>
						<span className='sr-only'>{line.kind === 'removed' ? 'Removed: ' : line.kind === 'added' ? 'Added: ' : ''}</span>
						<span className='min-w-0'>{line.text || ' '}</span>
					</div>
				),
			)}
		</div>
	)
}

// A narrow card would break TR-5 after its hyphen
function WholeNumbers({ text }: { text: string }) {
	return text.split(/(\bTR-\d+)/).map((part, i) =>
		i % 2 === 1 ? (
			<span key={i} className='whitespace-nowrap'>
				{part}
			</span>
		) : (
			part
		),
	)
}

function Detail({ kind, entry }: { kind: Exclude<ChangeDetail, null>; entry: HistoryEntry }) {
	// The old value is the story's id in the exported project, which means nothing here
	if (entry.field === 'imported') return <p className='text-xs leading-5 break-words text-slate-100'>{entry.newValue}</p>
	// The line already says where it went
	if (entry.field === 'position') {
		return (
			<p className='text-xs leading-5 break-words text-slate-400'>
				Was <WholeNumbers text={entry.oldValue ?? ''} />
			</p>
		)
	}
	return kind === 'lines' ? (
		<LinesChange from={entry.oldValue} to={entry.newValue} />
	) : (
		<TextChange from={entry.oldValue} to={entry.newValue} />
	)
}

function RevertButton({ entry, isOff }: { entry: HistoryEntry; isOff: boolean }) {
	const fetcher = useFetcher<{ error?: string }>({ key: `revert-${entry.id}` })
	const busy = fetcher.state !== 'idle'
	const failed = fetcher.state === 'idle' && typeof fetcher.data?.error === 'string'
	return (
		<button
			type='button'
			disabled={busy || isOff}
			onClick={() => fetcher.submit(jsonToFormData({ type: 'revert', eventId: entry.id }), { method: 'POST' })}
			className={cn(
				'inline-flex h-6 shrink-0 items-center gap-1 rounded px-1.5 text-[11px] transition-colors',
				'focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-slate-400',
				isOff && 'opacity-50',
				failed ? 'text-red-300' : 'text-slate-500 hover:bg-slate-700 hover:text-slate-100 group-hover:text-slate-300',
			)}
			title='Set this back to how it was before this change'
			aria-label={`Revert: ${startedByText(entry.person, null, entry.actor)} ${describeChange(entry).text}`}
		>
			{busy ? <Loader2 className='h-3 w-3 animate-spin' aria-hidden /> : <Undo2 className='h-3 w-3' aria-hidden />}
			{busy ? 'Reverting' : failed ? 'Not reverted' : 'Revert'}
		</button>
	)
}

function HistoryRow({ entry, now, hasDescription }: { entry: HistoryEntry; now: Date; hasDescription: boolean }) {
	const [open, setOpen] = useState(false)
	const { text, detail } = describeChange(entry)
	const at = new Date(entry.at)
	const dotClass =
		entry.actorKind === 'agent'
			? 'bg-sky-400 ring-sky-400/20'
			: entry.actorKind === 'import' || entry.actorKind === 'github'
				? 'bg-slate-800 ring-slate-500'
				: 'bg-slate-300 ring-slate-300/15'
	const names = startedByNames(entry.person, entry.actor)
	const line = (
		<>
			<bdi
				className={cn('font-medium', entry.actorKind === 'agent' ? 'text-sky-300' : 'text-slate-100')}
				title={nameTooltip(names.lead, entry.email)}
			>
				{names.lead}
			</bdi>
			{names.agent !== null && <span className='text-slate-400'> · {names.agent}</span>}{' '}
			<span className='text-slate-300' title={entry.valueName ? (entry.newValue ?? entry.oldValue ?? undefined) : undefined}>
				<WholeNumbers text={text} />
			</span>{' '}
			<span className='whitespace-nowrap text-slate-500'>
				<span aria-hidden>· </span>
				<time
					dateTime={entry.at}
					title={at.toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' })}
					className='tabular-nums'
					suppressHydrationWarning
				>
					{startedAgo(at, now)}
				</time>
				{detail && (
					<ChevronRight
						className={cn(
							'ml-1 inline h-3 w-3 align-[-2px] transition-transform motion-reduce:transition-none',
							open && 'rotate-90',
						)}
						aria-hidden
					/>
				)}
			</span>
		</>
	)
	return (
		<li className='group relative pl-5'>
			<span className={cn('absolute left-[3px] top-[9px] h-[7px] w-[7px] rounded-full ring-2', dotClass)} aria-hidden />
			<div className='flex items-start gap-2 py-1'>
				{detail ? (
					<button
						type='button'
						onClick={() => setOpen(!open)}
						aria-expanded={open}
						className='min-w-0 flex-1 rounded text-left text-xs leading-5 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-slate-400'
					>
						{line}
					</button>
				) : (
					<p className='min-w-0 flex-1 text-xs leading-5'>{line}</p>
				)}
				{entry.revertible && <RevertButton entry={entry} isOff={entry.field === 'description' && !hasDescription} />}
			</div>
			{detail && open && (
				<div className='pb-2 pr-1'>
					<Detail kind={detail} entry={entry} />
				</div>
			)}
		</li>
	)
}

/** Every change to the story, newest first; collapsed until asked for, then kept fresh by the board's live reloads. */
export function StoryHistory({
	storyId,
	hasDescription,
}: {
	storyId: string
	/** Until the description is here, no change to it can be reverted */
	hasDescription: boolean
}) {
	const { projectId } = useParams()
	const [open, setOpen] = useState(false)
	const [limit, setLimit] = useState(PAGE)
	const fetcher = useFetcher<HistoryAnswer>({ key: `history-${storyId}` })
	const url = `/tracker/${projectId}/history?story=${encodeURIComponent(storyId)}&limit=${limit}&moves=1&blockers=1`
	// Loads once per open or page; after that the router reloads it with the board
	const load = useRef(fetcher.load)
	load.current = fetcher.load

	useEffect(() => {
		if (open && projectId) void load.current(url)
	}, [open, url, projectId])

	// A reload that fails keeps the changes already listed
	const [history, setHistory] = useState<HistoryData | null>(null)
	const answer = fetcher.data
	useEffect(() => {
		if (answer && 'entries' in answer) setHistory(answer)
	}, [answer])
	const failed = fetcher.state === 'idle' && answer !== undefined && 'error' in answer
	const now = new Date()

	return (
		<section className='border-t border-slate-700' aria-label='History'>
			<button
				type='button'
				onClick={() => setOpen(!open)}
				aria-expanded={open}
				className='flex w-full items-center gap-1.5 px-3 py-3 text-xs uppercase tracking-wide text-slate-400 transition-colors hover:text-slate-200 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-slate-400'
			>
				<ChevronRight
					className={cn('h-3.5 w-3.5 transition-transform motion-reduce:transition-none', open && 'rotate-90')}
					aria-hidden
				/>
				History
			</button>
			{open && (
				<div className='px-3 pb-3'>
					{!history && failed ? (
						<button
							type='button'
							onClick={() => void load.current(url)}
							className='rounded py-1 text-xs text-slate-400 hover:text-slate-100 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-slate-400'
						>
							Not loaded. Try again
						</button>
					) : !history ? (
						<p className='flex items-center gap-2 py-1 text-xs text-slate-500'>
							<Loader2 className='h-3 w-3 animate-spin' aria-hidden />
							Loading history
						</p>
					) : history.entries.length === 0 ? (
						<p className='py-1 text-xs text-slate-500'>No changes yet.</p>
					) : (
						<>
							<ol className='relative before:absolute before:left-[6px] before:top-3 before:bottom-3 before:w-px before:bg-slate-700'>
								{history.entries.map(entry => (
									<HistoryRow key={entry.id} entry={entry} now={now} hasDescription={hasDescription} />
								))}
							</ol>
							{history.hasMore && (
								<button
									type='button'
									onClick={() => setLimit(limit + PAGE)}
									disabled={fetcher.state !== 'idle'}
									className='mt-1 ml-5 rounded px-1.5 py-1 text-xs text-slate-400 hover:bg-slate-700 hover:text-slate-100 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-slate-400'
								>
									Show older changes
								</button>
							)}
						</>
					)}
				</div>
			)}
		</section>
	)
}
