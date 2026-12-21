import { createCookie, type AppLoadContext } from 'react-router'
import { z } from 'zod'
import { redirectToKey } from '~/types'
import { contextToBackendConfig } from '~/utils/backendConfig'
import { trackEvent } from '~/utils/events.server'
import type { GoogleIdentity } from '~/utils/google.server'
import type { GoogleMatch } from '~/utils/googleAccount.server'
import { routes } from '~/utils/routes'
import {
	createUserSessionAndRedirect,
	flashToast,
	getUserSession,
	isSecureEnvironment,
	updateSessionAndRedirect,
} from '~/utils/session.server'

const VALID_MS = 10 * 60 * 1000
// The browser keeps them longer than they count, so an expired one still says where to go back to
const KEPT_SECONDS = 60 * 60

/** One trip to Google and back. */
const Attempt = z.object({
	state: z.string(),
	nonce: z.string(),
	codeVerifier: z.string(),
	redirectTo: z.string().nullable(),
	expiresAt: z.number(),
})
type Attempt = z.infer<typeof Attempt>

/** Someone Google has vouched for who still has to say how to join their existing account. */
const Pending = z.object({
	googleId: z.string(),
	email: z.string(),
	authoritative: z.boolean(),
	redirectTo: z.string().nullable(),
	expiresAt: z.number(),
})
type Pending = z.infer<typeof Pending>

type CookieName = '__google_attempt' | '__google_pending'

function cookie(name: CookieName, context: AppLoadContext) {
	return createCookie(name, {
		httpOnly: true,
		sameSite: 'lax',
		secure: isSecureEnvironment(context),
		path: '/auth/google',
		maxAge: KEPT_SECONDS,
		// Named, so one signed cookie can't stand in for another
		secrets: [`${contextToBackendConfig(context).sessionSecret}:${name}`],
	})
}

async function read<T>(name: CookieName, schema: z.ZodType<T>, request: Request, context: AppLoadContext): Promise<T | null> {
	const value: unknown = await cookie(name, context).parse(request.headers.get('Cookie'))
	return schema.safeParse(value).data ?? null
}

export const readAttempt = (request: Request, context: AppLoadContext) => read('__google_attempt', Attempt, request, context)
export const readPending = (request: Request, context: AppLoadContext) => read('__google_pending', Pending, request, context)

export function attemptCookie(attempt: Omit<Attempt, 'expiresAt'>, context: AppLoadContext): Promise<string> {
	return cookie('__google_attempt', context).serialize({ ...attempt, expiresAt: Date.now() + VALID_MS } satisfies Attempt)
}

export function pendingCookie(google: GoogleIdentity, redirectTo: string | null, context: AppLoadContext): Promise<string> {
	const { googleId, email, authoritative } = google
	return cookie('__google_pending', context).serialize({
		googleId,
		email,
		authoritative,
		redirectTo,
		expiresAt: Date.now() + VALID_MS,
	} satisfies Pending)
}

export async function clearGoogleCookies(headers: Headers, context: AppLoadContext): Promise<void> {
	for (const name of ['__google_attempt', '__google_pending'] as const) {
		headers.append('Set-Cookie', await cookie(name, context).serialize('', { maxAge: 0 }))
	}
}

/** Back to the login page with a toast, still heading where they were going. */
export async function backToLogin(
	request: Request,
	context: AppLoadContext,
	redirectTo: string | null,
	message: string,
): Promise<Response> {
	const search = redirectTo === null ? '' : `?${new URLSearchParams({ [redirectToKey]: redirectTo }).toString()}`
	const session = await getUserSession(request, context)
	const response = await updateSessionAndRedirect(
		context,
		session,
		it => flashToast(it, { title: message, variant: 'destructive' }),
		`${routes.login}${search}`,
	)
	await clearGoogleCookies(response.headers, context)
	return response
}

/** Ends the trip for every match that needs no further question. */
export async function finishGoogleSignIn(
	match: Exclude<GoogleMatch, { status: 'confirm' }>,
	google: GoogleIdentity,
	redirectTo: string | null,
	request: Request,
	context: AppLoadContext,
): Promise<Response> {
	if (match.status === 'linkedElsewhere') {
		return backToLogin(request, context, redirectTo, `${google.email} is connected to a different Google account.`)
	}
	const { user, created } = match
	if (created) trackEvent('sign_up', { method: 'google', email: user.email, userId: user.id }, request, context)
	else trackEvent('login', { method: 'google' }, request, context)
	const response = await createUserSessionAndRedirect(user, context, redirectTo ?? routes.tracker, request)
	await clearGoogleCookies(response.headers, context)
	return response
}
