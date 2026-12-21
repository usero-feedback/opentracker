import type { AppLoadContext } from 'react-router'
import { z } from 'zod'
import { contextToBackendConfig } from '~/utils/backendConfig'
import { get } from '~/utils/frontendConfig'
import { base64Url, normaliseEmail } from '~/utils/members.server'

export interface GoogleConfig {
	clientId: string
	clientSecret: string
	authUrl: string
	tokenUrl: string
}

/** Someone Google has vouched for: their permanent id and their verified address. */
export interface GoogleIdentity {
	googleId: string
	email: string
	/** False when the address is hosted elsewhere, so its owner may have changed since Google checked it */
	authoritative: boolean
}

export const GOOGLE_FAILED = 'Google sign-in failed. Try again.'

/** The reason goes in the log, so it never holds a token, a code or the secret. */
export class GoogleSignInError extends Error {
	constructor(
		reason: string,
		readonly userMessage: string = GOOGLE_FAILED,
	) {
		super(reason)
	}
}

/** Null when this copy has no Google keys: the button hides and the routes 404. */
export function googleConfig(context: AppLoadContext): GoogleConfig | null {
	// The e2e suite's stand-in for Google. Dev server only, so a deployed copy can never be pointed at it
	const fake = import.meta.env.DEV ? get('VITE_FAKE_GOOGLE_ORIGIN', import.meta.env) : undefined
	if (fake) return { clientId: 'fake-id', clientSecret: 'fake-secret', authUrl: `${fake}/auth`, tokenUrl: `${fake}/token` }
	const { googleClientId, googleClientSecret } = contextToBackendConfig(context)
	if (!googleClientId || !googleClientSecret) return null
	return {
		clientId: googleClientId,
		clientSecret: googleClientSecret,
		authUrl: 'https://accounts.google.com/o/oauth2/v2/auth',
		tokenUrl: 'https://oauth2.googleapis.com/token',
	}
}

export function requireGoogleConfig(context: AppLoadContext): GoogleConfig {
	const config = googleConfig(context)
	if (!config) throw new Response('Not found', { status: 404 })
	return config
}

export function redirectUri(request: Request): string {
	return `${new URL(request.url).origin}/auth/google/callback`
}

export function randomToken(): string {
	return base64Url(crypto.getRandomValues(new Uint8Array(32)).buffer)
}

export async function googleAuthUrl(
	config: GoogleConfig,
	input: { redirectUri: string; state: string; nonce: string; codeVerifier: string },
): Promise<string> {
	const challenge = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(input.codeVerifier))
	const params = new URLSearchParams({
		client_id: config.clientId,
		redirect_uri: input.redirectUri,
		response_type: 'code',
		scope: 'openid email profile',
		state: input.state,
		nonce: input.nonce,
		code_challenge: base64Url(challenge),
		code_challenge_method: 'S256',
		// Without it Google silently reuses its only signed-in account, so nobody could switch
		prompt: 'select_account',
	})
	return `${config.authUrl}?${params.toString()}`
}

const TokenReply = z.object({ id_token: z.string().min(1) })
const TOKEN_TIMEOUT_MS = 10_000

/** Swaps the one-time code for an id token. */
export async function fetchIdToken(
	config: GoogleConfig,
	input: { code: string; codeVerifier: string; redirectUri: string },
): Promise<string> {
	let status: number
	let body: unknown
	try {
		const response = await fetch(config.tokenUrl, {
			method: 'POST',
			body: new URLSearchParams({
				grant_type: 'authorization_code',
				client_id: config.clientId,
				client_secret: config.clientSecret,
				code: input.code,
				code_verifier: input.codeVerifier,
				redirect_uri: input.redirectUri,
			}),
			signal: AbortSignal.timeout(TOKEN_TIMEOUT_MS),
		})
		status = response.status
		body = await response.json()
	} catch {
		throw new GoogleSignInError('no usable answer from the token endpoint')
	}
	const reply = TokenReply.safeParse(body)
	if (status !== 200 || !reply.success) throw new GoogleSignInError(`token endpoint answered ${status}`)
	return reply.data.id_token
}

const IdTokenClaims = z.object({
	iss: z.enum(['https://accounts.google.com', 'accounts.google.com']),
	aud: z.string(),
	exp: z.number(),
	nonce: z.string(),
	sub: z.string().min(1),
	email: z.email(),
	email_verified: z.boolean(),
	hd: z.string().optional(),
})

function decodeClaims(idToken: string): unknown {
	try {
		const payload = (idToken.split('.')[1] ?? '').replace(/-/g, '+').replace(/_/g, '/')
		return JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(payload), c => c.charCodeAt(0))))
	} catch {
		return null
	}
}

/** Checks the claims, not the signature: the token came straight from Google over TLS (OpenID Connect Core 3.1.3.7). */
export function identityFromIdToken(
	idToken: string,
	expected: { clientId: string; nonce: string },
	now = Date.now(),
): GoogleIdentity {
	const claims = IdTokenClaims.safeParse(decodeClaims(idToken))
	if (!claims.success) {
		throw new GoogleSignInError(`bad id token claims: ${claims.error.issues.map(i => i.path.join('.')).join(', ')}`)
	}
	const { aud, exp, nonce, sub, email, email_verified, hd } = claims.data
	if (aud !== expected.clientId) throw new GoogleSignInError('id token is for another client')
	if (exp * 1000 <= now) throw new GoogleSignInError('id token has expired')
	if (nonce !== expected.nonce) throw new GoogleSignInError('id token nonce does not match')
	if (!email_verified) {
		throw new GoogleSignInError('email not verified', 'Google has not verified that email address, so it cannot be used here.')
	}
	const address = normaliseEmail(email)
	// Google's own rule: a Gmail address, or a verified one in a Workspace domain (hd)
	return { googleId: sub, email: address, authoritative: address.endsWith('@gmail.com') || Boolean(hd) }
}
