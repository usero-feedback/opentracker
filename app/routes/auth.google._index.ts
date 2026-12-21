import { redirect, type LoaderFunctionArgs } from 'react-router'
import { getRedirectToFromSearchParams } from '~/types'
import { googleAuthUrl, randomToken, redirectUri, requireGoogleConfig } from '~/utils/google.server'
import { attemptCookie } from '~/utils/googleSignIn.server'

// Starts "Sign in with Google"; needs a full page load, since it leaves the site
export const loader = async ({ request, context }: LoaderFunctionArgs) => {
	const config = requireGoogleConfig(context)
	const redirectTo = getRedirectToFromSearchParams(new URL(request.url).searchParams)
	const attempt = { state: randomToken(), nonce: randomToken(), codeVerifier: randomToken(), redirectTo }
	return redirect(await googleAuthUrl(config, { ...attempt, redirectUri: redirectUri(request) }), {
		headers: { 'Set-Cookie': await attemptCookie(attempt, context), 'Cache-Control': 'no-store' },
	})
}
