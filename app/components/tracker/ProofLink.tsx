import { ExternalLink, GitPullRequest } from 'lucide-react'
import { isPullRequestUrl, proofUrlLabel } from '~/utils/proof-url'

// The PR or preview link beside Accept and Reject; on a narrow card the host and path shrink to the icon
export function ProofLink({ url }: { url: string }) {
	const Icon = isPullRequestUrl(url) ? GitPullRequest : ExternalLink
	const label = proofUrlLabel(url)
	return (
		<a
			href={url}
			target='_blank'
			rel='noopener noreferrer'
			onClick={e => e.stopPropagation()}
			onPointerDown={e => e.stopPropagation()}
			title={url}
			aria-label={`Open ${label}`}
			className='inline-flex items-center gap-1 h-[26px] min-w-[26px] justify-center @md:justify-start px-1.5 rounded border border-slate-600/80 text-[11px] text-slate-300 hover:text-white hover:border-slate-400 hover:bg-slate-700/60 transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-slate-300'
		>
			<Icon className='h-3.5 w-3.5 shrink-0' aria-hidden='true' />
			<span className='hidden @md:block truncate max-w-[7.5rem] @xl:max-w-[10rem]'>{label}</span>
		</a>
	)
}
