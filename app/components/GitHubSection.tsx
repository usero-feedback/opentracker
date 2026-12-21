import { useFetcher } from 'react-router'
import { GITHUB_URL } from '~/components/SiteFooter'
import type { GitHubStatus } from '~/github/connection.server'
import { cn } from '~/lib/utils'
import type { SettingsActionData } from '~/routes/tracker.$projectId_.settings'
import { startedAgoLong } from '~/utils/agent-presence'
import { jsonToFormData } from '~/utils/deserialise'

const DOCS_URL = `${GITHUB_URL}/blob/main/docs/github.md`

const button =
	'inline-flex h-9 items-center rounded-md border border-slate-700 px-3 text-xs text-slate-200 transition-colors hover:bg-slate-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-500 disabled:opacity-50'

function ReadOnlyField({ id, label, value }: { id: string; label: string; value: string }) {
	return (
		<div className='mt-3'>
			<label htmlFor={id} className='text-xs text-slate-400'>
				{label}
			</label>
			<input
				id={id}
				readOnly
				value={value}
				onFocus={e => e.currentTarget.select()}
				className='mt-1 h-9 w-full rounded-md border border-slate-700 bg-slate-900 px-2.5 text-xs text-slate-300 focus:border-slate-500 focus:outline-none'
			/>
		</div>
	)
}

function statusLine({ lastAt, lastEvent, lastError }: NonNullable<GitHubStatus>, now: Date): string {
	if (lastAt === null) return 'Nothing received yet'
	return [lastEvent, lastError ?? 'worked', startedAgoLong(lastAt, now)].join(', ')
}

/** Commits and pull requests that move stories: the URL and secret for a GitHub webhook, and how its last delivery went. */
export function GitHubSection({ status, payloadUrl, now }: { status: GitHubStatus; payloadUrl: string; now: Date }) {
	const fetcher = useFetcher<SettingsActionData>({ key: 'github' })
	const busy = fetcher.state !== 'idle'
	const answer = busy ? undefined : fetcher.data
	const submit = (type: 'connectGitHub' | 'renewGitHubSecret' | 'disconnectGitHub') =>
		fetcher.submit(jsonToFormData({ type }), { method: 'POST' })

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
				<button type='button' disabled={busy} onClick={() => submit('connectGitHub')} className={cn(button, 'mt-3')}>
					Turn on
				</button>
			) : (
				<>
					<p className={cn('mt-2 text-xs', status.lastError === null ? 'text-slate-400' : 'text-rose-300')}>
						{statusLine(status, now)}
					</p>
					<ReadOnlyField id='github-url' label='Payload URL' value={payloadUrl} />
					{answer?.type === 'githubSecret' && (
						<ReadOnlyField id='github-secret' label='Secret, shown once' value={answer.secret} />
					)}
					<div className='mt-3 flex gap-2'>
						<button type='button' disabled={busy} onClick={() => submit('renewGitHubSecret')} className={button}>
							New secret
						</button>
						<button type='button' disabled={busy} onClick={() => submit('disconnectGitHub')} className={button}>
							Turn off
						</button>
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
