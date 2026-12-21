import { Check, Copy } from 'lucide-react'
import { useEffect, useState, type ReactNode } from 'react'
import { useFetcher, useRevalidator } from 'react-router'
import { GITHUB_URL } from '~/components/SiteFooter'
import type { GitHubStatus } from '~/github/connection.server'
import { cn } from '~/lib/utils'
import type { SettingsActionData } from '~/routes/tracker.$projectId_.settings'
import { startedAgoLong } from '~/utils/agent-presence'
import { jsonToFormData } from '~/utils/deserialise'

const DOCS_URL = `${GITHUB_URL}/blob/main/docs/github.md`

const button =
	'inline-flex h-9 shrink-0 items-center gap-1.5 rounded-md border border-slate-700 px-3 text-xs text-slate-200 transition-colors hover:bg-slate-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-500 disabled:opacity-50'
const quietButton =
	'inline-flex h-8 items-center rounded-md px-2.5 text-xs text-slate-400 transition-colors hover:bg-slate-800 hover:text-slate-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-500 disabled:opacity-50'

const CONFIRM = {
	renewGitHubSecret: {
		question: 'Make a new secret?',
		cost: 'Commits stop moving stories until you paste it into every repository.',
		action: 'New secret',
	},
	disconnectGitHub: {
		question: 'Turn off GitHub commits?',
		cost: 'Commits stop moving stories, and turning it back on makes a new secret.',
		action: 'Turn off',
	},
} as const
type Breaking = keyof typeof CONFIRM

function CopyField({ id, label, value }: { id: string; label: string; value: string }) {
	const [copied, setCopied] = useState(false)
	const copy = async () => {
		await navigator.clipboard.writeText(value)
		setCopied(true)
		setTimeout(() => setCopied(false), 1500)
	}
	return (
		<div className='flex min-w-0 items-stretch gap-2'>
			<input
				id={id}
				readOnly
				value={value}
				onFocus={e => e.currentTarget.select()}
				className='h-9 min-w-0 flex-1 rounded-md border border-slate-700 bg-slate-900 px-2.5 text-xs text-slate-300 focus:border-slate-500 focus:outline-none'
			/>
			<button type='button' onClick={copy} aria-label={`Copy ${label}`} className={button}>
				{copied ? <Check className='h-3.5 w-3.5 text-emerald-400' /> : <Copy className='h-3.5 w-3.5' />}
				<span aria-live='polite'>{copied ? 'Copied' : 'Copy'}</span>
			</button>
		</div>
	)
}

function Row({ label, htmlFor, children }: { label: string; htmlFor?: string; children: ReactNode }) {
	const Label = htmlFor ? 'label' : 'span'
	return (
		<div className='grid gap-1.5 sm:grid-cols-[7.5rem_1fr] sm:items-center sm:gap-3'>
			<Label htmlFor={htmlFor} className='text-xs text-slate-400'>
				{label}
			</Label>
			{children}
		</div>
	)
}

/** GitHub's own form, its fields in its order and by its names. */
function FillIn({ payloadUrl, secret, replacing }: { payloadUrl: string; secret: string; replacing: boolean }) {
	const secretRow = (
		<Row label='Secret' htmlFor='github-secret'>
			<CopyField id='github-secret' label='secret' value={secret} />
		</Row>
	)
	return (
		<div className='mt-4 rounded-lg border border-dashed border-emerald-500/40 bg-emerald-500/[0.06] p-3 motion-safe:animate-in motion-safe:fade-in sm:p-4'>
			<p className='text-xs leading-relaxed text-emerald-200'>
				{replacing
					? "Paste this into each repository's webhook on GitHub."
					: 'On GitHub, open your repository, then Settings, Webhooks, Add webhook. Fill it in like this.'}{' '}
				The secret is shown once.
			</p>
			<div className='mt-4 space-y-3'>
				{replacing ? (
					secretRow
				) : (
					<>
						<Row label='Payload URL' htmlFor='github-url'>
							<CopyField id='github-url' label='payload URL' value={payloadUrl} />
						</Row>
						<Row label='Content type'>
							<span className='text-xs text-slate-200'>application/json</span>
						</Row>
						{secretRow}
						<Row label='Which events'>
							<span className='text-xs leading-relaxed text-slate-200'>
								Let me select individual events: Pushes, Pull requests
							</span>
						</Row>
					</>
				)}
			</div>
		</div>
	)
}

const EVENT: Record<string, string> = { ping: 'Ping', push: 'Push', pull_request: 'Pull request' }

function Status({ status, now, hint }: { status: GitHubStatus; now: Date; hint: boolean }) {
	const { lastAt, lastEvent, lastError, isRunning } = status
	const ago = lastAt === null ? '' : startedAgoLong(lastAt, now)
	const event = EVENT[lastEvent ?? ''] ?? `"${lastEvent}"`
	const line =
		lastAt === null
			? 'Nothing received yet'
			: lastError !== null
				? `${event}, ${ago}: ${lastError}`
				: isRunning
					? `${event} arrived, ${ago}`
					: lastEvent === 'ping'
						? `Connected, ${ago}`
						: `${event} worked, ${ago}`
	return (
		<div className={cn('flex items-start gap-2 text-xs leading-5', lastError === null ? 'text-slate-400' : 'text-rose-300')}>
			<span
				aria-hidden
				className={cn(
					'mt-[7px] h-1.5 w-1.5 shrink-0 rounded-full',
					lastAt === null || isRunning ? 'border border-slate-600' : lastError === null ? 'bg-emerald-400' : 'bg-rose-400',
				)}
			/>
			<p>
				{line}
				{lastAt === null && hint && '. If GitHub shows 401 under Recent Deliveries, make a new secret.'}
			</p>
		</div>
	)
}

/** Commits and pull requests that move stories: what to paste into GitHub, and how its last delivery went. */
export function GitHubSection({ status, payloadUrl, now }: { status: GitHubStatus | null; payloadUrl: string; now: Date }) {
	const fetcher = useFetcher<SettingsActionData>({ key: 'github' })
	const { revalidate } = useRevalidator()
	const [confirming, setConfirming] = useState<Breaking | null>(null)
	// Repositories that already have the URL only need the new secret
	const [replacing, setReplacing] = useState(false)
	const busy = fetcher.state !== 'idle'
	const answer = busy ? undefined : fetcher.data
	const secret = answer?.type === 'githubSecret' ? answer.secret : null
	const submit = (type: 'connectGitHub' | Breaking) => {
		setReplacing(type === 'renewGitHubSecret' && status !== null && status.lastAt !== null)
		setConfirming(null)
		void fetcher.submit(jsonToFormData({ type }), { method: 'POST' })
	}

	// Back from GitHub's tab, its first delivery is probably in, or the last one done
	const waiting = status !== null && (status.lastAt === null || status.isRunning)
	useEffect(() => {
		if (!waiting) return
		const onVisible = () => document.visibilityState === 'visible' && void revalidate()
		document.addEventListener('visibilitychange', onVisible)
		return () => document.removeEventListener('visibilitychange', onVisible)
	}, [waiting, revalidate])

	return (
		<section aria-labelledby='github-heading' className='mt-16'>
			<div className='flex items-baseline justify-between gap-4'>
				<h2 id='github-heading' className='text-sm font-medium text-slate-200'>
					GitHub commits
				</h2>
				<a
					href={DOCS_URL}
					target='_blank'
					rel='noreferrer'
					aria-label='GitHub commits docs'
					className='rounded text-xs text-slate-400 underline decoration-slate-600 underline-offset-4 hover:text-slate-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-500'
				>
					Docs
				</a>
			</div>

			{status === null ? (
				<div className='mt-2 flex flex-wrap items-center justify-between gap-x-6 gap-y-3'>
					<p className='text-xs leading-relaxed text-slate-400'>
						<span className='text-slate-200'>[Finishes #12]</span> in a commit or pull request finishes story 12.
					</p>
					<button type='button' disabled={busy} onClick={() => submit('connectGitHub')} className={button}>
						Turn on
					</button>
				</div>
			) : (
				<>
					{secret !== null ? (
						<FillIn payloadUrl={payloadUrl} secret={secret} replacing={replacing} />
					) : (
						<div className='mt-3'>
							<Row label='Payload URL' htmlFor='github-url'>
								<CopyField id='github-url' label='payload URL' value={payloadUrl} />
							</Row>
						</div>
					)}
					<div className='mt-3'>
						{confirming === null ? (
							<div className='flex flex-wrap items-start justify-between gap-x-6 gap-y-2'>
								<div className='min-w-0 flex-1 basis-60 py-1.5'>
									<Status status={status} now={now} hint={secret === null} />
								</div>
								<div className='-mx-2.5 flex items-center gap-1'>
									<button
										type='button'
										disabled={busy}
										onClick={() => setConfirming('renewGitHubSecret')}
										className={quietButton}
									>
										New secret
									</button>
									<button type='button' disabled={busy} onClick={() => setConfirming('disconnectGitHub')} className={quietButton}>
										Turn off
									</button>
								</div>
							</div>
						) : (
							<Confirm
								key={confirming}
								{...CONFIRM[confirming]}
								onConfirm={() => submit(confirming)}
								onCancel={() => setConfirming(null)}
							/>
						)}
					</div>
				</>
			)}
			{answer?.type === 'error' && (
				<p role='alert' className='mt-2 text-xs text-rose-300'>
					{answer.error}
				</p>
			)}
		</section>
	)
}

function Confirm({
	question,
	cost,
	action,
	onConfirm,
	onCancel,
}: {
	question: string
	cost: string
	action: string
	onConfirm: () => void
	onCancel: () => void
}) {
	return (
		<div
			role='group'
			aria-label={question}
			onKeyDown={e => e.key === 'Escape' && onCancel()}
			className='flex flex-wrap items-center justify-between gap-x-6 gap-y-2'
		>
			<div className='min-w-0 flex-1 basis-60 py-1.5 text-xs leading-5'>
				<p className='text-slate-100'>{question}</p>
				<p className='text-slate-400'>{cost}</p>
			</div>
			<div className='flex items-center gap-1'>
				<button
					type='button'
					autoFocus
					onClick={onConfirm}
					className='inline-flex h-8 items-center rounded-md bg-rose-500/15 px-2.5 text-xs text-rose-200 transition-colors hover:bg-rose-500/25 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-rose-400'
				>
					{action}
				</button>
				<button type='button' onClick={onCancel} className={quietButton}>
					Cancel
				</button>
			</div>
		</div>
	)
}
