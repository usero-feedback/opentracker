import { Link } from 'react-router'
import { Wordmark } from '~/components/Wordmark'

export const GITHUB_URL = 'https://github.com/usero-feedback/opentracker'

export function SiteFooter() {
	return (
		<footer className='px-6 py-12 border-t border-white/5'>
			<div className='max-w-5xl mx-auto flex flex-col gap-8 md:flex-row md:items-start md:justify-between'>
				<div className='flex flex-col gap-3'>
					<Link to='/' className='flex items-center self-start'>
						<Wordmark className='text-base' />
					</Link>
					<p className='max-w-xs text-xs leading-relaxed text-white/30'>
						Not affiliated with Pivotal, VMware or Broadcom. Pivotal Tracker is a trademark of Broadcom.
					</p>
				</div>
				<nav aria-label='Footer' className='flex flex-wrap items-center gap-x-8 gap-y-3 text-sm text-white/45'>
					<Link to='/blog' prefetch='intent' className='hover:text-white/80 transition-colors'>
						Blog
					</Link>
					<a href={GITHUB_URL} target='_blank' rel='noreferrer' className='hover:text-white/80 transition-colors'>
						GitHub
					</a>
					<Link to='/login' className='hover:text-white/80 transition-colors'>
						Log in
					</Link>
					<Link to='/signup' className='hover:text-white/80 transition-colors'>
						Sign up
					</Link>
				</nav>
			</div>
		</footer>
	)
}
