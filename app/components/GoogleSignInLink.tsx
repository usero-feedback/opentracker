import { Loader } from 'lucide-react'
import { useEffect, useState, type MouseEvent } from 'react'
import { useSearchParams } from 'react-router'
import { useSpinDelay } from 'spin-delay'
import googleG from '~/images/google-g.png'
import { getRedirectToFromSearchParams, redirectToKey } from '~/types'

export function GoogleSignInLink() {
	const [searchParams] = useSearchParams()
	const redirectTo = getRedirectToFromSearchParams(searchParams)
	const search = redirectTo === null ? '' : `?${new URLSearchParams({ [redirectToKey]: redirectTo }).toString()}`
	const [leaving, setLeaving] = useState(false)
	const showSpinner = useSpinDelay(leaving, { delay: 100, minDuration: 100 })

	// Back can restore this page exactly as it was left, spinner included
	useEffect(() => {
		const onPageShow = (event: PageTransitionEvent) => {
			if (event.persisted) setLeaving(false)
		}
		window.addEventListener('pageshow', onPageShow)
		return () => window.removeEventListener('pageshow', onPageShow)
	}, [])

	const onClick = (event: MouseEvent) => {
		const opensElsewhere = event.metaKey || event.ctrlKey || event.shiftKey || event.altKey
		if (!opensElsewhere) setLeaving(true)
	}

	// A plain link: the router can't follow a redirect off the site. Colours are Google's dark button.
	return (
		<>
			<a
				href={`/auth/google${search}`}
				onClick={onClick}
				aria-busy={leaving}
				className="relative flex h-10 w-full items-center justify-center gap-2.5 rounded-md border border-[#8e918f] bg-[#131314] px-3 font-['Google_Sans',var(--font-sans)] text-sm font-medium text-[#e3e3e3] transition-colors hover:bg-[#232325] active:bg-[#303032] aria-busy:bg-[#303032] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-400"
			>
				{/* Google's own G, unaltered as its branding rules ask, so the spinner sits apart from it */}
				<img src={googleG} alt='' width={20} height={20} />
				Continue with Google
				{showSpinner && <Loader className='absolute right-3 size-4 animate-spin' aria-hidden />}
			</a>
			<div className='my-6 flex items-center gap-3 text-xs text-slate-400'>
				<span className='h-px flex-1 bg-slate-800' />
				or
				<span className='h-px flex-1 bg-slate-800' />
			</div>
		</>
	)
}
