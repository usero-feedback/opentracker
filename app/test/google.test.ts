import type { PrismaClient } from '@prisma/client'
import { createCookie, type AppLoadContext } from 'react-router'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { passwordService } from '~/backend/passwordService'
import { handleLiveSocket } from '~/live/socket.server'
import { resetToolCallRateLimit } from '~/mcp/rateLimit'
import { action as connectAction, loader as connectLoader } from '~/routes/_.auth.google.connect'
import { action as loginAction, loader as loginLoader } from '~/routes/_.login'
import { action as profileAction, loader as profileLoader } from '~/routes/_.profile'
import { loader as signupLoader } from '~/routes/_.signup'
import { action as membersAction } from '~/routes/tracker.$projectId_.members'
import { loader as startLoader } from '~/routes/auth.google._index'
import { loader as callbackLoader } from '~/routes/auth.google.callback'
import { sameSitePath } from '~/types'
import { getApiUser } from '~/utils/api-auth.server'
import { createApiKey } from '~/utils/api-key-create.server'
import { jsonToFormData } from '~/utils/deserialise'
import { googleConfig, GoogleSignInError, identityFromIdToken, type GoogleIdentity } from '~/utils/google.server'
import { linkGoogle, matchGoogleAccount, resetAndLinkGoogle } from '~/utils/googleAccount.server'
import { pendingCookie } from '~/utils/googleSignIn.server'
import { createInvite, ownerMembership } from '~/utils/members.server'
import { AUTH_ATTEMPTS_PER_MINUTE } from '~/utils/rateLimit.server'
import { createStorage, getUser, getUserSession } from '~/utils/session.server'
import { sessionCookie, testContext } from './context'
import { createTestDb } from './d1'

vi.mock('@aws-sdk/client-ses', () => ({ SESClient: class {}, SendEmailCommand: class {} }))

const ORIGIN = 'http://localhost:5173'
const CLIENT = { GOOGLE_CLIENT_ID: 'client-id', GOOGLE_CLIENT_SECRET: 'client-secret' }
const PASSWORD = 'correct horse'

let prisma: PrismaClient
let db: Awaited<ReturnType<typeof createTestDb>>['db']
let dispose: () => Promise<void>
let serial = 0

beforeAll(async () => {
	;({ prisma, db, dispose } = await createTestDb())
}, 30_000)
afterAll(async () => {
	await prisma.$disconnect()
	await dispose()
})
beforeEach(() => resetToolCallRateLimit())
afterEach(() => {
	vi.unstubAllGlobals()
	vi.unstubAllEnvs()
	vi.restoreAllMocks()
})

// A new one per request, as the Worker makes
const fresh = (vars: Record<string, string> = CLIENT): AppLoadContext => testContext(db, vars)
const newPerson = () => ({ googleId: `google-${++serial}`, email: `person-${serial}@example.com`, authoritative: true })
const passwordUser = async (email: string) =>
	prisma.user.create({ data: { email, password: await passwordService.hashPassword(PASSWORD) } })

function idToken(claims: Record<string, unknown>): string {
	const part = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url')
	return `${part({ alg: 'RS256' })}.${part(claims)}.signature`
}

const goodClaims = () => ({
	iss: 'https://accounts.google.com',
	aud: 'client-id',
	exp: Math.floor(Date.now() / 1000) + 3600,
	nonce: 'the-nonce',
	sub: '1234',
	email: ' Ann@Example.com '.trim(),
	email_verified: true,
})

describe('id token', () => {
	const read = (claims: Record<string, unknown>) =>
		identityFromIdToken(idToken(claims), { clientId: 'client-id', nonce: 'the-nonce' })

	it('gives the id and the normalised address, from either issuer spelling', () => {
		expect(read(goodClaims())).toEqual({ googleId: '1234', email: 'ann@example.com', authoritative: false })
		expect(read({ ...goodClaims(), iss: 'accounts.google.com' }).googleId).toBe('1234')
	})

	it('counts Google as the authority only for Gmail and Workspace addresses', () => {
		const authoritative = (change: Record<string, unknown>) => read({ ...goodClaims(), ...change }).authoritative
		expect(authoritative({ email: 'Ann@Gmail.com' })).toBe(true)
		expect(authoritative({ hd: 'example.com' })).toBe(true)
		expect(authoritative({ email: 'ann@notgmail.com' })).toBe(false)
		expect(authoritative({ email: 'ann@gmail.com.example.com' })).toBe(false)
		expect(authoritative({ hd: '' })).toBe(false)
	})

	it.each([
		['another issuer', { iss: 'https://evil.example' }],
		['another client', { aud: 'other' }],
		['an expired token', { exp: Math.floor(Date.now() / 1000) - 1 }],
		['another nonce', { nonce: 'other' }],
		['a missing nonce', { nonce: undefined }],
		['an unverified address', { email_verified: false }],
		['a verified flag that is not a boolean', { email_verified: 'true' }],
		['a missing verified flag', { email_verified: undefined }],
		['no subject', { sub: '' }],
	])('refuses %s', (_, change) => {
		expect(() => read({ ...goodClaims(), ...change })).toThrow(GoogleSignInError)
	})

	it('refuses something that is not a token, without repeating it', () => {
		for (const junk of ['', 'secret-junk', 'a.!!.c']) {
			expect(() => identityFromIdToken(junk, { clientId: 'client-id', nonce: 'the-nonce' })).toThrow(/^bad id token claims/)
		}
	})
})

describe('sameSitePath', () => {
	it('keeps paths on this site', () => {
		for (const path of ['/', '/tracker/abc?story=3#top', '/invite/a_b-c']) expect(sameSitePath(path)).toBe(path)
	})

	it('refuses everything a browser would take off it', () => {
		const away = [
			'https://evil.example',
			'//evil.example',
			'/\\evil.example',
			'\\\\evil.example',
			'/\t/evil.example',
			'/\n\\evil.example',
			'/.//evil.example',
			'javascript:alert(1)',
			'evil.example',
			'',
			null,
		]
		for (const value of away) expect(sameSitePath(value)).toBeNull()
	})
})

describe('config', () => {
	it('is off unless both keys are set, and then hides the button and 404s the routes', async () => {
		expect(googleConfig(fresh())).not.toBeNull()
		const incomplete: Record<string, string>[] = [{}, { GOOGLE_CLIENT_ID: 'a' }, { GOOGLE_CLIENT_SECRET: 'b' }]
		for (const vars of incomplete) {
			const request = () => new Request(`${ORIGIN}/login`)
			expect((await loginLoader({ request: request(), params: {}, context: fresh(vars) })).google).toBe(false)
			expect((await signupLoader({ request: request(), params: {}, context: fresh(vars) })).google).toBe(false)
			for (const loader of [startLoader, callbackLoader, connectLoader]) {
				await expect(loader({ request: request(), params: {}, context: fresh(vars) })).rejects.toMatchObject({ status: 404 })
			}
		}
		expect((await loginLoader({ request: new Request(`${ORIGIN}/login`), params: {}, context: fresh() })).google).toBe(true)
	})

	it('follows the fake Google only on the dev server', () => {
		vi.stubEnv('VITE_FAKE_GOOGLE_ORIGIN', 'http://localhost:1')
		expect(googleConfig(fresh())?.tokenUrl).toBe('http://localhost:1/token')
		vi.stubEnv('DEV', false)
		expect(googleConfig(fresh())?.tokenUrl).toBe('https://oauth2.googleapis.com/token')
		expect(googleConfig(fresh({}))).toBeNull()
	})
})

describe('matching an account', () => {
	it('creates one with no password, then finds it by Google id even after its address changed', async () => {
		const person = newPerson()
		const created = await matchGoogleAccount(prisma, person)
		expect(created).toMatchObject({ status: 'signIn', created: true, user: { email: person.email } })
		expect(await prisma.user.findUnique({ where: { googleId: person.googleId } })).toMatchObject({ password: '' })
		const again = await matchGoogleAccount(prisma, { ...person, email: 'renamed@example.com' })
		expect(again).toMatchObject({ status: 'signIn', created: false, user: { email: person.email } })
	})

	it('asks before joining an account with the same address, and changes nothing', async () => {
		const person = newPerson()
		const user = await passwordUser(person.email)
		expect(await matchGoogleAccount(prisma, person)).toEqual({ status: 'confirm', userId: user.id })
		expect(await prisma.user.findUnique({ where: { id: user.id } })).toEqual(user)
	})

	it('never moves a link to another Google account', async () => {
		const person = newPerson()
		const user = await prisma.user.create({ data: { googleId: person.googleId, email: person.email, password: '' } })
		const other = { ...person, googleId: 'another' }
		await createApiKey(prisma, user, 'agent')
		expect(await matchGoogleAccount(prisma, other)).toEqual({ status: 'linkedElsewhere' })
		expect(await linkGoogle(prisma, user, other)).toBeNull()
		expect(await resetAndLinkGoogle(prisma, user.id, other)).toBeNull()
		expect(await prisma.user.findUnique({ where: { id: user.id } })).toEqual(user)
		expect(await prisma.apiKey.count({ where: { userId: user.id } })).toBe(1)
	})

	it('signs both in to one account when two callbacks race', async () => {
		const person = newPerson()
		const matches = await Promise.all([1, 2, 3].map(() => matchGoogleAccount(prisma, person)))
		const ids = matches.map(m => (m.status === 'signIn' ? m.user.id : m.status))
		expect(new Set(ids).size).toBe(1)
		expect(matches.filter(m => m.status === 'signIn' && m.created)).toHaveLength(1)
		expect(await prisma.user.count({ where: { email: person.email } })).toBe(1)
	})

	it('cancels the unaccepted invites the account sent, and no others', async () => {
		const person = newPerson()
		const [user, teammate] = await Promise.all([passwordUser(person.email), passwordUser(newPerson().email)])
		const project = await prisma.project.create({ data: { name: 'Team', userId: user.id, members: ownerMembership(user.id) } })
		const invite = (email: string, invitedByUserId: string, acceptedAt: Date | null = null) =>
			prisma.projectInvite.create({
				data: {
					projectId: project.id,
					email,
					role: 'owner',
					tokenHash: `${project.id}:${email}`,
					invitedByUserId,
					expiresAt: new Date(Date.now() + 60_000),
					acceptedAt,
				},
			})
		await invite('open@example.com', user.id)
		await invite('joined@example.com', user.id, new Date())
		await invite('theirs@example.com', teammate.id)
		await resetAndLinkGoogle(prisma, user.id, person)
		const left = await prisma.projectInvite.findMany({ where: { projectId: project.id }, orderBy: { email: 'asc' } })
		expect(left.map(i => i.email)).toEqual(['joined@example.com', 'theirs@example.com'])
	})

	it('does not reset an account whose address is no longer the one Google vouched for', async () => {
		const person = newPerson()
		const user = await passwordUser(person.email)
		await createApiKey(prisma, user, 'agent')
		expect(await resetAndLinkGoogle(prisma, user.id, { ...person, email: `old-${person.email}` })).toBeNull()
		expect(await prisma.user.findUnique({ where: { id: user.id } })).toEqual(user)
		expect(await prisma.apiKey.count({ where: { userId: user.id } })).toBe(1)
	})

	it('asks again when a reset stopped halfway, and finishes it then', async () => {
		const person = newPerson()
		const user = await passwordUser(person.email)
		await prisma.user.update({ where: { id: user.id }, data: { password: '', sessionVersion: 1 } })
		expect(await matchGoogleAccount(prisma, person)).toEqual({ status: 'confirm', userId: user.id })
		expect(await resetAndLinkGoogle(prisma, user.id, person)).toMatchObject({ sessionVersion: 2 })
	})
})

// A browser's cookies across requests
function browser() {
	const jar = new Map<string, string>()
	const take = (headers: Headers) => {
		for (const line of headers.getSetCookie()) {
			const [pair, ...attributes] = line.split('; ')
			const at = pair.indexOf('=')
			if (attributes.includes('Max-Age=0')) jar.delete(pair.slice(0, at))
			else jar.set(pair.slice(0, at), pair.slice(at + 1))
		}
	}
	return {
		jar,
		take,
		request: (path: string, body?: Record<string, unknown>) =>
			new Request(`${ORIGIN}${path}`, {
				method: body ? 'POST' : 'GET',
				body: body ? jsonToFormData(body) : undefined,
				headers: { Cookie: [...jar].map(([k, v]) => `${k}=${v}`).join('; ') },
			}),
	}
}
type Browser = ReturnType<typeof browser>

const asResponse = (value: unknown): Response => {
	if (!(value instanceof Response)) throw new Error('expected a Response')
	return value
}
const location = (response: Response) => response.headers.get('Location')

async function toastOf(b: Browser): Promise<string> {
	const session = await getUserSession(b.request('/login'), fresh())
	return z.object({ title: z.string() }).parse(session.get('toast')).title
}

async function start(b: Browser, search = ''): Promise<URL> {
	const response = await startLoader({ request: b.request(`/auth/google${search}`), params: {}, context: fresh() })
	b.take(response.headers)
	return new URL(location(response) ?? '')
}

/** Google signs this person in: its token endpoint answers once the browser comes back. */
async function comeBack(b: Browser, sentTo: URL, person: GoogleIdentity): Promise<Response> {
	const token = idToken({
		...goodClaims(),
		nonce: sentTo.searchParams.get('nonce'),
		sub: person.googleId,
		email: person.email,
		hd: person.authoritative ? 'example.com' : undefined,
	})
	vi.stubGlobal(
		'fetch',
		vi.fn(async () => Response.json({ id_token: token })),
	)
	return callback(b, `?code=the-code&state=${sentTo.searchParams.get('state')}`)
}

async function callback(b: Browser, search: string): Promise<Response> {
	const response = await callbackLoader({ request: b.request(`/auth/google/callback${search}`), params: {}, context: fresh() })
	b.take(response.headers)
	return response
}

const signedInAs = async (b: Browser) => (await getUser(b.request('/'), fresh()))?.email ?? null

describe('the trip to Google', () => {
	it('starts with PKCE, state and nonce, and a cookie no script or other site can use', async () => {
		const b = browser()
		const response = await startLoader({ request: b.request('/auth/google'), params: {}, context: fresh() })
		const url = new URL(location(response) ?? '')
		expect(url.origin + url.pathname).toBe('https://accounts.google.com/o/oauth2/v2/auth')
		expect(Object.fromEntries(url.searchParams)).toMatchObject({
			client_id: 'client-id',
			redirect_uri: `${ORIGIN}/auth/google/callback`,
			response_type: 'code',
			scope: 'openid email',
			code_challenge_method: 'S256',
		})
		const cookie = response.headers.get('Set-Cookie') ?? ''
		expect(cookie).toContain('HttpOnly')
		expect(cookie).toContain('SameSite=Lax')
		expect(cookie).not.toContain('Secure')
	})

	it('signs a new person up, lands them where they were going and clears its cookies', async () => {
		const b = browser()
		const person = newPerson()
		const response = await comeBack(b, await start(b, '?redirectTo=%2Finvite%2Fabc'), person)
		expect(location(response)).toBe('/invite/abc')
		expect(await signedInAs(b)).toBe(person.email)
		expect([...b.jar.keys()].filter(name => name.startsWith('__google'))).toEqual([])
	})

	it('swaps the code with our secret and the verifier that matches the challenge', async () => {
		const b = browser()
		const sentTo = await start(b)
		await comeBack(b, sentTo, newPerson())
		const init = vi.mocked(fetch).mock.calls[0]?.[1]
		const body = z.instanceof(URLSearchParams).parse(init?.body)
		expect(Object.fromEntries(body)).toMatchObject({
			grant_type: 'authorization_code',
			code: 'the-code',
			client_id: 'client-id',
			client_secret: 'client-secret',
			redirect_uri: `${ORIGIN}/auth/google/callback`,
		})
		const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(body.get('code_verifier') ?? ''))
		expect(Buffer.from(digest).toString('base64url')).toBe(sentTo.searchParams.get('code_challenge'))
	})

	it('marks its cookies Secure outside the dev server', async () => {
		vi.stubEnv('DEV', false)
		const context = fresh({ ...CLIENT, ENVIRONMENT: 'prod' })
		const response = await startLoader({ request: browser().request('/auth/google'), params: {}, context })
		expect(response.headers.get('Set-Cookie')).toContain('; Secure')
		expect(await pendingCookie(newPerson(), null, context)).toContain('; Secure')
	})

	it('drops a redirect target on another site', async () => {
		const b = browser()
		const response = await comeBack(b, await start(b, '?redirectTo=%2F%5Cevil.example'), newPerson())
		expect(location(response)).toBe('/tracker')
	})

	it('goes back to login with a reason, still heading to the same place, whenever it fails', async () => {
		vi.spyOn(console, 'error').mockImplementation(() => {})
		const back = '/login?redirectTo=%2Ftracker%2Fabc'
		const begin = async () => {
			const b = browser()
			return { b, state: (await start(b, '?redirectTo=%2Ftracker%2Fabc')).searchParams.get('state') }
		}

		const cancelled = await begin()
		expect(location(await callback(cancelled.b, `?error=access_denied&state=${cancelled.state}`))).toBe(back)
		expect(await toastOf(cancelled.b)).toBe('Google sign-in was cancelled.')

		const forged = await begin()
		const askGoogle = vi.fn()
		vi.stubGlobal('fetch', askGoogle)
		expect(location(await callback(forged.b, '?code=x&state=forged'))).toBe(back)
		expect(askGoogle).not.toHaveBeenCalled()
		expect(await toastOf(forged.b)).toBe('Google sign-in failed. Try again.')

		const down = await begin()
		vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('unreachable')))
		expect(location(await callback(down.b, `?code=x&state=${down.state}`))).toBe(back)
		expect(await toastOf(down.b)).toBe('Google sign-in failed. Try again.')

		const late = await begin()
		vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 11 * 60 * 1000)
		expect(location(await callback(late.b, `?code=x&state=${late.state}`))).toBe(back)
		vi.mocked(Date.now).mockRestore()
		expect(await toastOf(late.b)).toBe('Google sign-in timed out. Try again.')

		expect(location(await callback(browser(), '?code=x&state=y'))).toBe('/login')
	})

	it('never logs the code, the token or the secret', async () => {
		const log = vi.spyOn(console, 'error').mockImplementation(() => {})
		const b = browser()
		const sentTo = await start(b)
		vi.stubGlobal(
			'fetch',
			vi.fn(async () => Response.json({ id_token: idToken({ ...goodClaims(), sub: 'private-sub' }) })),
		)
		await callback(b, `?code=private-code&state=${sentTo.searchParams.get('state')}`)
		const logged = log.mock.calls.flat().map(String).join(' ')
		expect(logged).toContain('nonce does not match')
		expect(logged).not.toMatch(/private-code|private-sub|client-secret|signature/)
	})

	it('limits callbacks per address', async () => {
		for (let i = 0; i < AUTH_ATTEMPTS_PER_MINUTE; i++) await callback(browser(), '?code=x&state=y')
		const b = browser()
		await start(b, '?redirectTo=%2Ftracker%2Fabc')
		expect(location(await callback(b, '?code=x&state=y'))).toBe('/login?redirectTo=%2Ftracker%2Fabc')
		expect(await toastOf(b)).toContain('Too many requests')
	})
})

describe('an account that already has a password', () => {
	async function reachConnect(authoritative = true) {
		const person = { ...newPerson(), authoritative }
		const user = await passwordUser(person.email)
		const b = browser()
		const response = await comeBack(b, await start(b, '?redirectTo=%2Ftracker%2Fabc'), person)
		expect(location(response)).toBe('/auth/google/connect')
		expect(await signedInAs(b)).toBeNull()
		return { person, user, b }
	}
	const connect = (b: Browser, body: Record<string, unknown>) =>
		connectAction({ request: b.request('/auth/google/connect', body), params: {}, context: fresh() })
	const passwordWorks = async (email: string) => {
		vi.spyOn(console, 'error').mockImplementation(() => {})
		const result = await loginAction({
			request: browser().request('/login', { email, password: PASSWORD }),
			params: {},
			context: fresh(),
		})
		return result instanceof Response
	}

	it('stays signed out on a wrong password and links on the right one, ending nothing else', async () => {
		vi.spyOn(console, 'error').mockImplementation(() => {})
		const { person, user, b } = await reachConnect()
		const elsewhere = await sessionCookie(fresh(), user)
		expect(await connect(b, { type: 'password', password: 'wrong' })).not.toBeInstanceOf(Response)
		expect(await prisma.user.findUnique({ where: { id: user.id } })).toEqual(user)

		const response = asResponse(await connect(b, { type: 'password', password: PASSWORD }))
		b.take(response.headers)
		expect(location(response)).toBe('/tracker/abc')
		expect(await signedInAs(b)).toBe(person.email)
		expect(await passwordWorks(person.email)).toBe(true)
		expect(await getUser(new Request(ORIGIN, { headers: { Cookie: elsewhere } }), fresh())).not.toBeNull()
	})

	it('without the password: links, and the old password, keys, sessions and live boards stop', async () => {
		const { person, user, b } = await reachConnect()
		const project = await prisma.project.create({
			data: { name: 'Kept', userId: user.id, members: ownerMembership(user.id) },
		})
		const created = await createApiKey(prisma, user, 'agent')
		if (!('apiKey' in created)) throw new Error('expected a key')
		const withKey = () => new Request(ORIGIN, { headers: { Authorization: `Bearer ${created.apiKey}` } })
		// One session from before versions existed, one from after
		const storage = createStorage(fresh())
		const legacy = await storage.getSession()
		legacy.set('user', { id: user.id, email: user.email })
		const old = [(await storage.commitSession(legacy)).split(';')[0], await sessionCookie(fresh(), user)]
		const withCookie = (cookie: string) => new Request(ORIGIN, { headers: { Cookie: cookie } })
		for (const cookie of old) expect(await getUser(withCookie(cookie), fresh())).not.toBeNull()
		expect(await getApiUser(withKey(), fresh())).not.toBeNull()

		const revoked: string[] = []
		const context = fresh()
		const background: Promise<unknown>[] = []
		context.cloudflare.ctx.waitUntil = promise => void background.push(promise)
		Object.assign(context.cloudflare.env, {
			BOARD_LIVE: {
				idFromName: (name: string) => name,
				get: (id: string) => ({
					revokeUser: async (userId: string) => {
						// Slow enough to be lost unless the Worker is told to wait
						await new Promise(resolve => setTimeout(resolve, 200))
						revoked.push(`${id}:${userId}`)
					},
				}),
			},
		})
		const request = b.request('/auth/google/connect', { type: 'reset' })
		const response = asResponse(await connectAction({ request, params: {}, context }))
		b.take(response.headers)
		await Promise.all(background)

		expect(location(response)).toBe('/tracker/abc')
		expect(await signedInAs(b)).toBe(person.email)
		expect(revoked).toEqual([`${project.id}:${user.id}`])
		for (const cookie of old) {
			expect(await getUser(withCookie(cookie), fresh())).toBeNull()
			const socket = new Request(`${ORIGIN}/tracker/${project.id}/live`, { headers: { Cookie: cookie, Upgrade: 'websocket' } })
			expect((await handleLiveSocket(socket, fresh(), project.id)).status).toBe(404)
		}
		expect(await getApiUser(withKey(), fresh())).toBeNull()
		expect(await passwordWorks(person.email)).toBe(false)
		expect(await prisma.project.count({ where: { id: project.id } })).toBe(1)
	})

	it('refuses the reset for an address Google cannot vouch for, and still takes the password', async () => {
		vi.spyOn(console, 'error').mockImplementation(() => {})
		const { user, b } = await reachConnect(false)
		const page = await connectLoader({ request: b.request('/auth/google/connect'), params: {}, context: fresh() })
		expect(page).toMatchObject({ email: user.email, authoritative: false })
		expect(await connect(b, { type: 'reset' })).not.toBeInstanceOf(Response)
		expect(await prisma.user.findUnique({ where: { id: user.id } })).toEqual(user)
		expect(await connect(b, { type: 'password', password: PASSWORD })).toBeInstanceOf(Response)
	})

	it('cannot keep an invite made while the account is reset, new or sent again', async () => {
		const { person, user } = await reachConnect()
		const project = await prisma.project.create({ data: { name: 'Team', userId: user.id, members: ownerMembership(user.id) } })
		const cookie = await sessionCookie(fresh(), user)
		const send = (email: string) =>
			membersAction({
				request: new Request(`${ORIGIN}/tracker/${project.id}/members`, {
					method: 'POST',
					body: jsonToFormData({ type: 'invite', email, role: 'owner' }),
					headers: { Cookie: cookie },
				}),
				params: { projectId: project.id },
				context: fresh(),
			})
		expect(await send('before@example.com')).toMatchObject({ data: { type: 'invited' } })
		await prisma.projectInvite.deleteMany({ where: { projectId: project.id } })

		// Hashing the new link is the last step before the invite is stored
		const digest = crypto.subtle.digest.bind(crypto.subtle)
		vi.spyOn(crypto.subtle, 'digest').mockImplementationOnce(async (algorithm, bytes) => {
			await resetAndLinkGoogle(prisma, user.id, person)
			return digest(algorithm, bytes)
		})
		expect(await send('planted@example.com')).toMatchObject({ data: { type: 'error' } })
		expect(await prisma.projectInvite.count({ where: { projectId: project.id } })).toBe(0)

		const input = { projectId: project.id, email: 'again@example.com', role: 'owner', secret: 'test-session-secret' } as const
		const current = await createInvite(prisma, { ...input, invitedBy: { id: user.id, sessionVersion: 1 } })
		expect(current.ok).toBe(true)
		const ended = await createInvite(prisma, { ...input, invitedBy: { id: user.id, sessionVersion: 0 } })
		expect(ended.ok).toBe(false)
		expect(await prisma.projectInvite.count({ where: { projectId: project.id } })).toBe(0)
	})

	it('ends a password login that read the account just before the reset', async () => {
		const { person, user } = await reachConnect()
		await resetAndLinkGoogle(prisma, user.id, person)
		const cookie = await sessionCookie(fresh(), user)
		expect(await getUser(new Request(ORIGIN, { headers: { Cookie: cookie } }), fresh())).toBeNull()
	})

	it('asks even a browser logged in to the account, since someone else may have logged it in', async () => {
		const person = newPerson()
		const user = await passwordUser(person.email)
		const b = browser()
		const [name, value] = (await sessionCookie(fresh(), user)).split(/=(.*)/)
		b.jar.set(name, value)
		expect(location(await comeBack(b, await start(b), person))).toBe('/auth/google/connect')
		expect(await prisma.user.findUnique({ where: { id: user.id } })).toEqual(user)
	})

	it('does not link an account whose address changed while the password was checked', async () => {
		vi.spyOn(console, 'error').mockImplementation(() => {})
		const { user, b } = await reachConnect()
		vi.spyOn(passwordService, 'verifyPassword').mockImplementationOnce(async () => {
			await prisma.user.update({ where: { id: user.id }, data: { email: `victim-${user.email}` } })
			return true
		})
		expect(await connect(b, { type: 'password', password: PASSWORD })).not.toBeInstanceOf(Response)
		expect(await prisma.user.findUnique({ where: { id: user.id } })).toMatchObject({ googleId: null })
	})

	it('needs its own signed cookie: none, an old one or another cookie in its place goes back to login', async () => {
		const { b } = await reachConnect()
		const other = browser()
		await start(other)
		const swapped = browser()
		swapped.jar.set('__google_pending', other.jar.get('__google_attempt') ?? '')
		// The right contents, so only the signature can tell them apart
		const signedFor = async (name: string) => {
			const cookie = createCookie('__google_pending', { secrets: [`test-session-secret:${name}`] })
			const jar = browser()
			const pending = { ...newPerson(), redirectTo: '/right', expiresAt: Date.now() + 60_000 }
			jar.take(new Headers({ 'Set-Cookie': await cookie.serialize(pending) }))
			return jar
		}
		for (const jar of [browser(), swapped, await signedFor('__google_attempt')]) {
			expect(location(asResponse(await connect(jar, { type: 'reset' })))).toBe('/login')
		}
		expect(location(asResponse(await connect(await signedFor('__google_pending'), { type: 'reset' })))).toBe('/right')
		vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 11 * 60 * 1000)
		expect(location(asResponse(await connect(b, { type: 'reset' })))).toBe('/login?redirectTo=%2Ftracker%2Fabc')
	})

	it('shares the login limit', async () => {
		vi.spyOn(console, 'error').mockImplementation(() => {})
		const { b } = await reachConnect()
		for (let i = 0; i < AUTH_ATTEMPTS_PER_MINUTE; i++) await connect(b, { type: 'password', password: 'wrong' })
		expect(await connect(b, { type: 'password', password: PASSWORD })).toMatchObject({ init: { status: 429 } })
	})
})

describe('a Google-only account', () => {
	const post = async (user: { id: string; email: string; sessionVersion?: number }, body: Record<string, unknown>) => {
		const headers = { Cookie: await sessionCookie(fresh(), user) }
		const request = new Request(`${ORIGIN}/profile`, { method: 'POST', body: jsonToFormData(body), headers })
		return profileAction({ request, params: {}, context: fresh() })
	}

	it('fails password login like any other, whatever is typed', async () => {
		vi.spyOn(console, 'error').mockImplementation(() => {})
		const person = newPerson()
		await prisma.user.create({ data: { googleId: person.googleId, email: person.email, password: '' } })
		expect(await passwordService.verifyPassword('', '')).toBe(false)
		const b = browser()
		const request = b.request('/login', { email: person.email, password: PASSWORD })
		const refusal = { passwordError: 'Invalid email or password' }
		expect(await loginAction({ request, params: {}, context: fresh() })).toEqual(refusal)
		const unknown = b.request('/login', { email: newPerson().email, password: PASSWORD })
		expect(await loginAction({ request: unknown, params: {}, context: fresh() })).toEqual(refusal)
	})

	it('cannot be given a password by a session that is reset while the request runs', async () => {
		vi.spyOn(console, 'error').mockImplementation(() => {})
		const person = newPerson()
		const user = await passwordUser(person.email)
		vi.spyOn(passwordService, 'hashPassword').mockImplementationOnce(async () => {
			await resetAndLinkGoogle(prisma, user.id, person)
			return 'planted:hash'
		})
		await post(user, { type: 'setPassword', newPassword: PASSWORD })
		expect(await prisma.user.findUnique({ where: { id: user.id } })).toMatchObject({ password: '', sessionVersion: 1 })
	})

	it('cannot change a profile from a session that ended while the request ran', async () => {
		vi.spyOn(console, 'error').mockImplementation(() => {})
		const user = await passwordUser(newPerson().email)
		vi.spyOn(passwordService, 'verifyPassword').mockImplementationOnce(async () => {
			await prisma.user.update({ where: { id: user.id }, data: { sessionVersion: { increment: 1 } } })
			return true
		})
		const change = { type: 'updateProfile', email: `moved-${user.email}`, currentPassword: PASSWORD, newPassword: 'planted' }
		expect(await post(user, change)).not.toBeInstanceOf(Response)
		expect(await prisma.user.findUnique({ where: { id: user.id } })).toMatchObject({
			email: user.email,
			password: user.password,
		})
	})

	it('cannot keep an API key made while the account is reset', async () => {
		const person = newPerson()
		const user = await passwordUser(person.email)
		// Hashing the new key is the last step before it is stored
		const digest = crypto.subtle.digest.bind(crypto.subtle)
		vi.spyOn(crypto.subtle, 'digest').mockImplementationOnce(async (algorithm, bytes) => {
			await resetAndLinkGoogle(prisma, user.id, person)
			return digest(algorithm, bytes)
		})
		const result = await post(user, { type: 'createApiKey', name: 'planted' })
		expect(await prisma.apiKey.count({ where: { userId: user.id } })).toBe(0)
		expect(location(asResponse(result))).toBe('/login?redirectTo=%2Fprofile')
	})

	it('logs out every other browser on a new password, first or changed, but not on a new address', async () => {
		const person = newPerson()
		const user = await prisma.user.create({ data: { googleId: person.googleId, email: person.email, password: '' } })
		const stored = () => prisma.user.findUniqueOrThrow({ where: { id: user.id } })
		const signedIn = async (cookie: string) =>
			(await getUser(new Request(ORIGIN, { headers: { Cookie: cookie } }), fresh())) !== null
		const change = { type: 'updateProfile', email: person.email, currentPassword: PASSWORD }

		for (const body of [
			{ type: 'setPassword', newPassword: PASSWORD },
			{ ...change, newPassword: 'another one' },
		]) {
			const elsewhere = await sessionCookie(fresh(), await stored())
			const b = browser()
			const response = asResponse(await post(await stored(), body))
			b.take(response.headers)
			expect(location(response)).toBe('/profile?updated=password')
			expect(await signedIn(elsewhere)).toBe(false)
			expect(await signedInAs(b)).toBe(person.email)
		}

		const other = await passwordUser(newPerson().email)
		const elsewhere = await sessionCookie(fresh(), other)
		const moved = asResponse(await post(other, { ...change, email: `moved-${other.email}` }))
		expect(location(moved)).toBe('/profile?updated=true')
		expect(await signedIn(elsewhere)).toBe(true)
	})

	it('sets a first password once, and never changes its address, with a password or without', async () => {
		vi.spyOn(console, 'error').mockImplementation(() => {})
		const person = newPerson()
		const user = await prisma.user.create({ data: { googleId: person.googleId, email: person.email, password: '' } })
		const stored = () => prisma.user.findUniqueOrThrow({ where: { id: user.id } })
		const load = async () => {
			const headers = { Cookie: await sessionCookie(fresh(), await stored()) }
			return profileLoader({ request: new Request(`${ORIGIN}/profile`, { headers }), params: {}, context: fresh() })
		}
		const change = { type: 'updateProfile', email: `new-${person.email}` }

		expect((await load()).user).toMatchObject({ hasPassword: false, googleConnected: true })
		await post(user, { ...change, currentPassword: 'anything' })
		expect(await stored()).toEqual(user)

		expect(await post(user, { type: 'setPassword', newPassword: PASSWORD })).toBeInstanceOf(Response)
		expect((await load()).user.hasPassword).toBe(true)
		const { password } = await stored()
		expect(await passwordService.verifyPassword(password, PASSWORD)).toBe(true)

		await post(await stored(), { type: 'setPassword', newPassword: 'taken over' })
		expect((await stored()).password).toBe(password)
		expect(await post(await stored(), { ...change, currentPassword: PASSWORD })).not.toBeInstanceOf(Response)
		expect((await stored()).email).toBe(person.email)
		const newPassword = { type: 'updateProfile', email: person.email, currentPassword: PASSWORD, newPassword: 'another one' }
		expect(await post(await stored(), newPassword)).toBeInstanceOf(Response)
	})

	it('still lets an account without Google change its address, unless Google is linked while the request runs', async () => {
		vi.spyOn(console, 'error').mockImplementation(() => {})
		const person = newPerson()
		const user = await passwordUser(person.email)
		const moveTo = (email: string) => post(user, { type: 'updateProfile', email, currentPassword: PASSWORD })
		const stored = () => prisma.user.findUniqueOrThrow({ where: { id: user.id } })
		expect(await moveTo(`first-${person.email}`)).toBeInstanceOf(Response)
		expect(await moveTo(person.email)).toBeInstanceOf(Response)
		vi.spyOn(passwordService, 'verifyPassword').mockImplementationOnce(async () => {
			await linkGoogle(prisma, user, person)
			return true
		})
		expect(await moveTo(`victim-${person.email}`)).not.toBeInstanceOf(Response)
		expect(await stored()).toMatchObject({ email: person.email, googleId: person.googleId })
	})
})
