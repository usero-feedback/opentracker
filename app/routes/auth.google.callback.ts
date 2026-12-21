import { redirect, type LoaderFunctionArgs } from 'react-router'
import { getPrisma } from '~/utils/db.server'
import {
	fetchIdToken,
	GOOGLE_FAILED,
	GoogleSignInError,
	identityFromIdToken,
	redirectUri,
	requireGoogleConfig,
} from '~/utils/google.server'
import { matchGoogleAccount } from '~/utils/googleAccount.server'
import { backToLogin, clearGoogleCookies, finishGoogleSignIn, pendingCookie, readAttempt } from '~/utils/googleSignIn.server'
import { authRateLimitMessage } from '~/utils/rateLimit.server'
import { getUser } from '~/utils/session.server'

// Google sends the browser back here
export const loader = async ({ request, context }: LoaderFunctionArgs): Promise<Response> => {
	const config = requireGoogleConfig(context)
	const attempt = await readAttempt(request, context)
	const redirectTo = attempt?.redirectTo ?? null
	const fail = (message: string) => backToLogin(request, context, redirectTo, message)

	const limited = authRateLimitMessage(request, 'google')
	if (limited) return fail(limited.message)
	if (!attempt || attempt.expiresAt <= Date.now()) return fail('Google sign-in timed out. Try again.')
	const params = new URL(request.url).searchParams
	if (params.get('state') !== attempt.state) return fail(GOOGLE_FAILED)
	if (params.get('error') === 'access_denied') return fail('Google sign-in was cancelled.')
	const code = params.get('code')
	if (!code) return fail(GOOGLE_FAILED)

	try {
		const idToken = await fetchIdToken(config, { code, codeVerifier: attempt.codeVerifier, redirectUri: redirectUri(request) })
		const google = identityFromIdToken(idToken, { clientId: config.clientId, nonce: attempt.nonce })
		const sessionUser = await getUser(request, context)
		const match = await matchGoogleAccount(getPrisma({ context }), google, sessionUser?.id ?? null)
		if (match.status !== 'confirm') return await finishGoogleSignIn(match, google, redirectTo, request, context)

		const response = redirect('/auth/google/connect')
		await clearGoogleCookies(response.headers, context)
		response.headers.append('Set-Cookie', await pendingCookie(google, redirectTo, context))
		return response
	} catch (error) {
		console.error('Google sign-in failed:', error)
		return fail(error instanceof GoogleSignInError ? error.userMessage : GOOGLE_FAILED)
	}
}
