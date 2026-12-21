import { Link } from 'react-router'
import { Wordmark } from '~/components/Wordmark'
import { HOSTED_SITE } from '~/utils/seo'

export const GITHUB_URL = 'https://github.com/usero-feedback/opentracker'

export function SiteFooter() {
	return (
		<footer className='border-t border-slate-800'>
			<div className='mx-auto flex max-w-6xl flex-col gap-8 px-4 py-12 md:flex-row md:items-start md:justify-between md:px-6'>
				<div className='flex flex-col gap-3'>
					<Link to='/' className='flex items-center self-start'>
						<Wordmark className='text-base' />
					</Link>
					<p className='max-w-xs text-xs leading-relaxed text-slate-400'>
						Not affiliated with Pivotal, VMware or Broadcom. Pivotal Tracker is a trademark of Broadcom.
					</p>
				</div>
				<nav aria-label='Footer' className='flex flex-wrap items-center gap-x-8 gap-y-3 text-sm text-slate-400'>
					<Link to='/blog' prefetch='intent' className='hover:text-slate-100 transition-colors'>
						Blog
					</Link>
					<Link to='/changelog' prefetch='intent' className='hover:text-slate-100 transition-colors'>
						Changelog
					</Link>
					<a href={GITHUB_URL} target='_blank' rel='noreferrer' className='hover:text-slate-100 transition-colors'>
						GitHub
					</a>
					{HOSTED_SITE && (
						<Link to='/privacy' prefetch='intent' className='hover:text-slate-100 transition-colors'>
							Privacy
						</Link>
					)}
					<Link to='/login' className='hover:text-slate-100 transition-colors'>
						Log in
					</Link>
					<Link to='/signup' className='hover:text-slate-100 transition-colors'>
						Sign up
					</Link>
				</nav>
			</div>
		</footer>
	)
}
