import { Check, ChevronDown, Copy } from 'lucide-react'
import { useEffect, useId, useState } from 'react'
import { useFetcher } from 'react-router'
import { GITHUB_URL } from '~/components/SiteFooter'
import { cn } from '~/lib/utils'
import type { SettingsActionData } from '~/routes/tracker.$projectId_.settings'
import { startedAgoLong } from '~/utils/agent-presence'
import { jsonToFormData } from '~/utils/deserialise'
import type { WebhookSummary } from '~/webhooks/webhooks.server'

const DOCS_URL = `${GITHUB_URL}/blob/main/docs/webhooks.md`

const quietButton =
	'inline-flex h-8 items-center gap-1.5 rounded-md px-2.5 text-xs text-slate-400 transition-colors hover:bg-slate-800 hover:text-slate-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-500 disabled:opacity-50'
const solidButton =
	'inline-flex shrink-0 items-center justify-center gap-1.5 rounded-md bg-slate-100 font-medium text-slate-900 transition-colors hover:bg-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-400 focus-visible:ring-offset-2 focus-visible:ring-offset-slate-950 disabled:cursor-not-allowed disabled:opacity-40'

type Health = 'unsent' | 'ok' | 'failing' | 'paused' | 'off'

const DOT: Record<Health, string> = {
	unsent: 'border border-slate-600',
	ok: 'bg-emerald-400',
	failing: 'bg-rose-400',
	paused: 'bg-amber-400',
	off: 'bg-amber-400',
}
const TEXT: Record<Health, string> = {
	unsent: 'text-slate-500',
	ok: 'text-slate-400',
	failing: 'text-rose-300',
	paused: 'text-amber-200',
	off: 'text-amber-200',
}

function isSuccess(status: number | null): boolean {
	return status !== null && status >= 200 && status < 300
}

function healthOf(hook: WebhookSummary, paused: boolean): Health {
	if (hook.disabledAt !== null) return 'off'
	if (paused) return 'paused'
	if (hook.lastSentAt === null) return 'unsent'
	return isSuccess(hook.lastStatus) ? 'ok' : 'failing'
}

function statusLine(hook: WebhookSummary, health: Health, now: Date): string {
	if (health === 'paused') return 'Paused: too many deliveries'
	if (hook.lastSentAt === null) return 'Nothing sent yet'
	const last = [hook.lastStatus, hook.lastError, startedAgoLong(hook.lastSentAt, now)].filter(part => part !== null).join(', ')
	return health === 'off' ? `Turned off: ${last}` : last
}

function ErrorLine({ fetcher, id }: { fetcher: ReturnType<typeof useFetcher<SettingsActionData>>; id?: string }) {
	if (fetcher.state !== 'idle' || fetcher.data?.type !== 'error') return null
	return (
		<p id={id} role='alert' className='mt-2 text-xs text-rose-300'>
			{fetcher.data.error}
		</p>
	)
}

// "21:12:44" today, "17 Dec 21:12" before, in the reader's time zone
function deliveryTime(sentAt: Date, now: Date): string {
	const today = sentAt.toDateString() === now.toDateString()
	const time = sentAt.toLocaleTimeString('en-GB', today ? undefined : { hour: '2-digit', minute: '2-digit' })
	return today ? time : `${sentAt.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })} ${time}`
}

/** Only rendered once opened in the browser, so local times never differ from the server's HTML. */
function DeliveryLog({ id, deliveries, now }: { id: string; deliveries: WebhookSummary['deliveries']; now: Date }) {
	return (
		<table id={id} className='mt-3 w-full text-left text-xs leading-6 tabular-nums'>
			<caption className='sr-only'>Recent deliveries, newest first</caption>
			<thead className='sr-only'>
				<tr>
					<th scope='col'>Time</th>
					<th scope='col'>Event</th>
					<th scope='col'>Result</th>
				</tr>
			</thead>
			<tbody>
				{deliveries.map(delivery => {
					const ok = isSuccess(delivery.status)
					return (
						<tr key={delivery.id} className='align-top'>
							<td className='whitespace-nowrap pr-3 text-slate-400'>
								<time dateTime={delivery.sentAt.toISOString()}>{deliveryTime(delivery.sentAt, now)}</time>
							</td>
							<td className='whitespace-nowrap pr-3 text-slate-200'>{delivery.event}</td>
							<td className={cn('w-full text-right', ok ? TEXT.ok : TEXT.failing)}>
								{[delivery.status, delivery.error].filter(part => part !== null).join(', ')}
							</td>
						</tr>
					)
				})}
			</tbody>
		</table>
	)
}

function WebhookRow({ hook, paused, now }: { hook: WebhookSummary; paused: boolean; now: Date }) {
	const fetcher = useFetcher<SettingsActionData>()
	const [confirming, setConfirming] = useState(false)
	const [open, setOpen] = useState(false)
	const logId = useId()
	const busy = fetcher.state !== 'idle'
	const health = healthOf(hook, paused)
	const submit = (type: 'deleteWebhook' | 'enableWebhook') =>
		fetcher.submit(jsonToFormData({ type, id: hook.id }), { method: 'POST' })
	const status = (
		<>
			<span aria-hidden className={cn('h-1.5 w-1.5 shrink-0 rounded-full', DOT[health])} />
			{statusLine(hook, health, now)}
		</>
	)

	return (
		<li aria-label={hook.url} className={cn('py-3 transition-opacity', busy && 'opacity-50')}>
			<div className='flex flex-wrap items-center gap-x-3 gap-y-2'>
				<div className='min-w-0 flex-1 basis-60'>
					<p title={hook.url} className='truncate text-sm text-slate-100'>
						{hook.url}
					</p>
					{hook.deliveries.length > 0 ? (
						<button
							type='button'
							aria-expanded={open}
							aria-controls={open ? logId : undefined}
							onClick={() => setOpen(!open)}
							className={cn(
								'group -mx-1.5 mt-0.5 inline-flex max-w-full items-center gap-2 rounded px-1.5 py-1 text-left text-xs tabular-nums transition-colors hover:bg-slate-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-500',
								TEXT[health],
							)}
						>
							<span className='sr-only'>Recent deliveries:</span>
							{status}
							<ChevronDown
								aria-hidden
								className={cn(
									'h-3.5 w-3.5 shrink-0 text-slate-500 transition-transform group-hover:text-slate-300 motion-reduce:transition-none',
									open && 'rotate-180',
								)}
							/>
						</button>
					) : (
						<p className={cn('mt-1 flex items-center gap-2 text-xs tabular-nums', TEXT[health])}>{status}</p>
					)}
				</div>
				<div className='-mr-2.5 flex items-center gap-1'>
					{confirming ? (
						<>
							<button
								type='button'
								autoFocus
								disabled={busy}
								onClick={() => submit('deleteWebhook')}
								className='inline-flex h-8 items-center rounded-md bg-rose-500/15 px-2.5 text-xs text-rose-200 transition-colors hover:bg-rose-500/25 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-rose-400'
							>
								Delete webhook
							</button>
							<button type='button' disabled={busy} onClick={() => setConfirming(false)} className={quietButton}>
								Cancel
							</button>
						</>
					) : (
						<>
							{health === 'off' && (
								<button
									type='button'
									disabled={busy}
									onClick={() => submit('enableWebhook')}
									className={cn(quietButton, 'text-slate-100')}
								>
									Enable
								</button>
							)}
							<button type='button' disabled={busy} onClick={() => setConfirming(true)} className={quietButton}>
								Delete
							</button>
						</>
					)}
				</div>
			</div>
			<ErrorLine fetcher={fetcher} />
			{open && <DeliveryLog id={logId} deliveries={hook.deliveries} now={now} />}
		</li>
	)
}

function NewSecret({ secret }: { secret: string }) {
	const [copied, setCopied] = useState(false)
	const copy = async () => {
		await navigator.clipboard.writeText(secret)
		setCopied(true)
	}
	return (
		<div className='mt-4 rounded-lg border border-dashed border-emerald-500/40 bg-emerald-500/[0.06] p-3 motion-safe:animate-in motion-safe:fade-in'>
			<label htmlFor='webhook-secret' className='text-xs text-emerald-200'>
				Signing secret, shown once
			</label>
			<div className='mt-2 flex items-stretch gap-2'>
				<input
					id='webhook-secret'
					readOnly
					value={secret}
					onFocus={e => e.currentTarget.select()}
					className='h-9 min-w-0 flex-1 rounded-md border border-slate-700 bg-slate-900 px-2.5 text-xs text-slate-300 focus:border-slate-500 focus:outline-none'
				/>
				<button type='button' onClick={copy} className={cn(solidButton, 'h-9 px-3 text-xs')}>
					{copied ? <Check className='h-3.5 w-3.5 text-emerald-600' /> : <Copy className='h-3.5 w-3.5' />}
					<span aria-live='polite'>{copied ? 'Copied' : 'Copy secret'}</span>
				</button>
			</div>
		</div>
	)
}

export function WebhooksSection({ webhooks, paused, now }: { webhooks: WebhookSummary[]; paused: boolean; now: Date }) {
	const fetcher = useFetcher<SettingsActionData>({ key: 'add-webhook' })
	const [url, setUrl] = useState('')
	const adding = fetcher.state !== 'idle'
	const added = fetcher.data?.type === 'webhookAdded' ? fetcher.data : null
	const failed = !adding && fetcher.data?.type === 'error'

	useEffect(() => {
		if (added) setUrl('')
	}, [added])

	const submit = (event: React.FormEvent) => {
		event.preventDefault()
		if (!url.trim() || adding) return
		fetcher.submit(jsonToFormData({ type: 'addWebhook', url: url.trim() }), { method: 'POST' })
	}

	return (
		<section aria-labelledby='webhooks-heading' className='mt-16'>
			<div className='flex items-baseline justify-between gap-4'>
				<h2 id='webhooks-heading' className='text-sm font-medium text-slate-200'>
					Outgoing webhooks
				</h2>
				<a
					href={DOCS_URL}
					target='_blank'
					rel='noreferrer'
					aria-label='Webhook docs'
					className='rounded text-xs text-slate-400 underline decoration-slate-600 underline-offset-4 transition-colors hover:text-slate-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-500'
				>
					Docs
				</a>
			</div>

			{webhooks.length > 0 && (
				<ul className='mt-3 divide-y divide-slate-800/80 border-y border-slate-800/80'>
					{webhooks.map(hook => (
						<WebhookRow key={hook.id} hook={hook} paused={paused} now={now} />
					))}
				</ul>
			)}

			<form onSubmit={submit} className='mt-3 flex flex-col gap-2 sm:flex-row'>
				<label htmlFor='webhook-url' className='sr-only'>
					Webhook URL
				</label>
				<input
					id='webhook-url'
					type='url'
					required
					autoComplete='off'
					spellCheck={false}
					placeholder='https://example.com/hook'
					value={url}
					onChange={e => setUrl(e.target.value)}
					aria-invalid={failed}
					aria-describedby={failed ? 'webhook-error' : undefined}
					className='h-10 w-full min-w-0 rounded-md border border-slate-700 bg-slate-900 px-3 text-sm text-slate-100 placeholder:text-slate-500 focus:border-slate-400 focus:outline-none focus-visible:ring-2 focus-visible:ring-slate-500/40 sm:flex-1'
				/>
				<button type='submit' disabled={!url.trim() || adding} className={cn(solidButton, 'h-10 px-4 text-sm')}>
					{adding ? 'Adding...' : 'Add webhook'}
				</button>
			</form>
			<ErrorLine fetcher={fetcher} id='webhook-error' />

			{added && webhooks.some(hook => hook.url === added.url) && <NewSecret key={added.secret} secret={added.secret} />}
		</section>
	)
}
