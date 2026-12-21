import { Link } from 'react-router'
import { redirectToKey } from '~/types'
import { routes } from '~/utils/routes'

/** A full page load, so analytics already running here don't follow. */
export function ForgotPasswordLink({ redirectTo }: { redirectTo: string | null }) {
	const search = redirectTo === null ? '' : `?${new URLSearchParams({ [redirectToKey]: redirectTo }).toString()}`
	return (
		<p className='mt-4 text-center text-sm'>
			<Link to={`${routes.forgotPassword}${search}`} reloadDocument className='underline'>
				Forgot password?
			</Link>
		</p>
	)
}
