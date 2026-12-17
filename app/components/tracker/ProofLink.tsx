import { ExternalLink, GitPullRequest } from 'lucide-react'
import { isPullRequestUrl, proofUrlLabel } from '~/utils/proof-url'

// The PR or preview link beside Accept and Reject: an icon, with the full URL in its tooltip and in the open story
export function ProofLink({ url }: { url: string }) {
	const Icon = isPullRequestUrl(url) ? GitPullRequest : ExternalLink
	return (
		<a
			href={url}
			target='_blank'
			rel='noopener noreferrer'
			onClick={e => e.stopPropagation()}
			onPointerDown={e => e.stopPropagation()}
			title={url}
			aria-label={`Open ${proofUrlLabel(url)}`}
			className='inline-flex items-center justify-center h-[26px] w-[26px] shrink-0 rounded border border-slate-600/80 text-slate-300 hover:text-white hover:border-slate-400 hover:bg-slate-700/60 transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-slate-300'
		>
			<Icon className='h-3.5 w-3.5' aria-hidden='true' />
		</a>
	)
}
