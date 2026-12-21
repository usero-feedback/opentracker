import { useSearchParams } from 'react-router'
import { getRedirectToFromSearchParams, redirectToKey } from '~/types'

export function GoogleSignInLink() {
	const [searchParams] = useSearchParams()
	const redirectTo = getRedirectToFromSearchParams(searchParams)
	const search = redirectTo === null ? '' : `?${new URLSearchParams({ [redirectToKey]: redirectTo }).toString()}`
	// A plain link: the router can't follow a redirect off the site
	return (
		<a href={`/auth/google${search}`} className='mt-4 block text-center text-sm underline'>
			Continue with Google
		</a>
	)
}
