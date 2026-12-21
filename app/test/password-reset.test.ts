import type { PrismaClient } from '@prisma/client'
import type { AppLoadContext } from 'react-router'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { passwordService } from '~/backend/passwordService'
import { resetToolCallRateLimit } from '~/mcp/rateLimit'
import { action as connectAction, loader as connectLoader } from '~/routes/_.auth.google.connect'
import { action as askAction, headers as askHeaders, loader as askLoader } from '~/routes/_.forgot-password'
import { action as loginAction, loader as loginLoader } from '~/routes/_.login'
import { action as profileAction } from '~/routes/_.profile'
import { action as resetAction, headers as resetHeaders, loader as resetLoader } from '~/routes/_.reset-password'
import { getApiUser } from '~/utils/api-auth.server'
import { createApiKey } from '~/utils/api-key-create.server'
import { jsonToFormData } from '~/utils/deserialise'
import { randomToken } from '~/utils/google.server'
import { linkGoogle, matchGoogleAccount, resetAndLinkGoogle } from '~/utils/googleAccount.server'
import { pendingCookie } from '~/utils/googleSignIn.server'
import { createInvite, ownerMembership } from '~/utils/members.server'
import {
	claimResetEmail,
	findReset,
	RESET_EMAIL_LIMITS,
	resetPassword,
	RESET_LINK_MS,
	saveReset,
} from '~/utils/passwordReset.server'
import { AUTH_ATTEMPTS_PER_MINUTE, clientIp } from '~/utils/rateLimit.server'
import { getUser, getUserSession } from '~/utils/session.server'
import { sessionCookie, testContext } from './context'
import { createTestDb } from './d1'

const SentEmail = z.object({
	Destination: z.object({ ToAddresses: z.array(z.string()) }),
	Message: z.object({ Body: z.object({ Html: z.object({ Data: z.string() }), Text: z.object({ Data: z.string() }) }) }),
})
const ses = vi.hoisted(() => ({ send: vi.fn(async (_command: { input: unknown }) => ({ MessageId: '1' })) }))
vi.mock('@aws-sdk/client-ses', () => ({
	SESClient: class {
		send = ses.send
	},
	SendEmailCommand: class {
		constructor(readonly input: unknown) {}
	},
}))

const ORIGIN = 'https://tracker.example'
const PASSWORD = 'correct horse'
const NEW_PASSWORD = 'battery staple'
const MINUTE = 60_000
const PROD = {
	ENVIRONMENT: 'prod',
	SES_AWS_ACCESS_KEY_ID: 'key-id',
	SES_AWS_SECRET_ACCESS_KEY: 'ses-secret',
	EMAIL_FROM: 'opentracker <from@example.com>',
	GOOGLE_CLIENT_ID: 'client-id',
	GOOGLE_CLIENT_SECRET: 'client-secret',
}

let prisma: PrismaClient
let db: Awaited<ReturnType<typeof createTestDb>>['db']
let dispose: () => Promise<void>
let serial = 0

beforeAll(async () => {
	;({ prisma, db, dispose } = await createTestDb())
})
afterAll(async () => {
	await prisma.$disconnect()
	await dispose()
})
beforeEach(() => {
	resetToolCallRateLimit()
	// A deployed copy: real emails, Secure cookies, no link in the log
	vi.stubEnv('DEV', false)
	vi.spyOn(console, 'log').mockImplementation(() => {})
	vi.spyOn(console, 'warn').mockImplementation(() => {})
	vi.spyOn(console, 'error').mockImplementation(() => {})
})
afterEach(() => {
	vi.unstubAllEnvs()
	vi.restoreAllMocks()
	ses.send.mockClear()
	ses.send.mockImplementation(async () => ({ MessageId: '1' }))
})

/** A context whose background work can be waited for. */
function fresh(vars: Record<string, string> = PROD, database: unknown = db) {
	const context = testContext(database, vars)
	const background: Promise<unknown>[] = []
	context.cloudflare.ctx.waitUntil = promise => void background.push(promise)
	return { context, settled: () => Promise.all(background) }
}
const newEmail = () => `person-${++serial}@example.com`
const newIp = () => `10.0.${Math.floor(++serial / 250)}.${serial % 250}`
const passwordUser = async (email = newEmail()) =>
	prisma.user.create({ data: { email, password: await passwordService.hashPassword(PASSWORD) } })
/** A working link's token, without the email. */
async function createReset(client: PrismaClient, email: string, now?: Date): Promise<string> {
	const token = randomToken()
	await saveReset(client, await client.user.findUniqueOrThrow({ where: { email } }), token, RESET_LINK_MS, now)
	return token
}
const stored = (id: string) => prisma.user.findUniqueOrThrow({ where: { id } })

function browser() {
	const jar = new Map<string, string>()
	const ip = newIp()
	return {
		take(headers: Headers) {
			for (const line of headers.getSetCookie()) {
				const [pair, ...attributes] = line.split('; ')
				const at = pair.indexOf('=')
				if (attributes.includes('Max-Age=0')) jar.delete(pair.slice(0, at))
				else jar.set(pair.slice(0, at), pair.slice(at + 1))
			}
		},
		jar,
		request: (path: string, body?: Record<string, unknown>) =>
			new Request(`${ORIGIN}${path}`, {
				method: body ? 'POST' : 'GET',
				body: body ? jsonToFormData(body) : undefined,
				headers: { Cookie: [...jar].map(([k, v]) => `${k}=${v}`).join('; '), 'cf-connecting-ip': ip },
			}),
	}
}
type Browser = ReturnType<typeof browser>

interface Answer {
	body: unknown
	status: number
	headers: Headers
	location: string | null
}
/** What the browser gets, whether the action returned a redirect, data with headers or plain data. */
function answer(b: Browser, result: unknown): Answer {
	if (result instanceof Response) {
		b.take(result.headers)
		return { body: null, status: result.status, headers: result.headers, location: result.headers.get('Location') }
	}
	const withInit = z
		.object({
			type: z.literal('DataWithResponseInit'),
			data: z.unknown(),
			init: z.custom<ResponseInit>().nullable(),
		})
		.safeParse(result)
	const headers = new Headers(withInit.data?.init?.headers)
	b.take(headers)
	return {
		body: withInit.success ? withInit.data.data : result,
		status: withInit.data?.init?.status ?? 200,
		headers,
		location: null,
	}
}

async function ask(b: Browser, email: string, search = '') {
	const { context, settled } = fresh()
	const request = b.request(`/forgot-password${search}`, { email })
	const got = answer(b, await askAction({ request, params: {}, context }))
	await settled()
	return got
}

function lastLink(to: string): URL {
	const sent = ses.send.mock.calls.map(([command]) => SentEmail.parse(command.input))
	const email = sent.filter(e => e.Destination.ToAddresses.includes(to)).at(-1)
	if (!email) throw new Error(`nothing sent to ${to}`)
	const { Html, Text } = email.Message.Body
	const url = z.string().parse(/https:\S+/.exec(Text.Data)?.[0])
	expect(Html.Data).toContain(`href="${url}"`)
	return new URL(url)
}
const lastToken = (to: string) => lastLink(to).hash.slice(1)

async function post(b: Browser, body: Record<string, unknown>, context: AppLoadContext = fresh().context) {
	return answer(b, await resetAction({ request: b.request('/reset-password', body), params: {}, context }))
}
const check = async (token: string) => (await post(browser(), { type: 'check', token })).body
const save = (b: Browser, token: string, password = NEW_PASSWORD) => post(b, { type: 'save', token, password })

const signedInAs = async (b: Browser) => (await getUser(b.request('/'), fresh().context))?.email ?? null
const sessionWorks = async (cookie: string) =>
	(await getUser(new Request(ORIGIN, { headers: { Cookie: cookie } }), fresh().context)) !== null
async function toastOf(b: Browser): Promise<string> {
	const session = await getUserSession(b.request('/'), fresh().context)
	return z.object({ title: z.string() }).parse(session.get('toast')).title
}
async function logIn(email: string, password: string) {
	const b = browser()
	const request = b.request('/login', { email, password })
	return { b, ...answer(b, await loginAction({ request, params: {}, context: fresh().context })) }
}
const passwordWorks = async (email: string, password: string) => (await logIn(email, password)).location !== null

/** The test database, with every query that mentions this table failing. */
const withBroken = (table: string) =>
	new Proxy(db, {
		get(target, key) {
			if (key === 'prepare') {
				return (sql: string) => {
					if (sql.includes(`\`${table}\``)) throw new Error(`${table} is broken`)
					return target.prepare(sql)
				}
			}
			const value: unknown = Reflect.get(target, key)
			return typeof value === 'function' ? value.bind(target) : value
		},
	})

/** The test database, with every query on accounts never finishing. */
const withStuckAccounts = () =>
	new Proxy(db, {
		get(target, key) {
			if (key !== 'prepare') {
				const value: unknown = Reflect.get(target, key)
				return typeof value === 'function' ? value.bind(target) : value
			}
			return (sql: string) => {
				if (!sql.includes('`User`')) return target.prepare(sql)
				const never = () => new Promise<never>(() => {})
				const statement = { bind: () => statement, all: never, run: never, raw: never, first: never }
				return statement
			}
		},
	})

describe('asking for a link', () => {
	it('emails it at once to an account, whatever case is typed, and stores only a hash', async () => {
		const user = await passwordUser()
		await ask(browser(), user.email.toUpperCase())
		expect(ses.send).toHaveBeenCalledTimes(1)
		const link = lastLink(user.email)
		expect(link.origin + link.pathname + link.search).toBe(`${ORIGIN}/reset-password`)
		const token = link.hash.slice(1)
		expect(token).toMatch(/^[\w-]{43}$/)
		const after = await stored(user.id)
		expect(after.resetTokenHash).toMatch(/^[0-9a-f]{64}$/)
		expect(JSON.stringify(after)).not.toContain(token)
		expect({ ...after, updatedAt: null, resetTokenHash: null, resetExpiresAt: null }).toEqual({ ...user, updatedAt: null })
	})

	it('answers the same for an address without an account, and emails nobody', async () => {
		const user = await passwordUser()
		const search = '?redirectTo=%2Ftracker%2Fabc'
		const known = await ask(browser(), user.email, search)
		ses.send.mockClear()
		const unknown = await ask(browser(), newEmail(), search)
		expect(ses.send).not.toHaveBeenCalled()
		const seen = ({ body, status, headers }: Answer) => ({ body, status, headers: [...headers] })
		expect(seen(unknown)).toEqual(seen(known))
		expect(known.body).toEqual({ asked: true })
	})

	it('answers before it looks for the account, so the wait says nothing either', async () => {
		const user = await passwordUser()
		const { context } = fresh(PROD, withStuckAccounts())
		const b = browser()
		const result = await askAction({ request: b.request('/forgot-password', { email: user.email }), params: {}, context })
		expect(answer(b, result).body).toEqual({ asked: true })
		expect(ses.send).not.toHaveBeenCalled()
	})

	describe('when SES fails', () => {
		const refuse = (email: string) => ses.send.mockRejectedValueOnce(new Error(`Email address is not verified: ${email}`))

		it('answers the same, keeps the older link working and lets the next ask through at once', async () => {
			const user = await passwordUser()
			const older = await createReset(prisma, user.email)
			const worked = await ask(browser(), newEmail())
			refuse(user.email)
			const failed = await ask(browser(), user.email)
			expect({ body: failed.body, headers: [...failed.headers] }).toEqual({ body: worked.body, headers: [...worked.headers] })
			const lost = lastToken(user.email)
			expect(await check(lost)).toEqual({ status: 'dead' })
			expect(await check(older)).toMatchObject({ status: 'open' })

			await ask(browser(), user.email)
			const next = lastToken(user.email)
			expect(next).not.toBe(lost)
			expect(await check(older)).toEqual({ status: 'dead' })
			expect(await check(next)).toMatchObject({ status: 'open' })
		})

		it('limits an address with an account like one without', async () => {
			const user = await passwordUser()
			for (let i = 0; i < RESET_EMAIL_LIMITS.address.perHour; i++) {
				refuse(user.email)
				expect((await ask(browser(), user.email)).body).toEqual({ asked: true })
			}
			expect((await ask(browser(), user.email)).body).toEqual({})
			expect(ses.send).toHaveBeenCalledTimes(RESET_EMAIL_LIMITS.address.perHour)
		})

		it('tells Sentry before the work ends, with neither the address nor the token anywhere in it or the error log', async () => {
			const user = await passwordUser()
			const reports: string[] = []
			vi.stubGlobal(
				'fetch',
				vi.fn(async (url: string, init: RequestInit) => {
					await new Promise(resolve => setTimeout(resolve, 100))
					reports.push(`${url} ${String(init.body)}`)
					return Response.json({ id: '1' })
				}),
			)
			refuse(user.email)
			const { context, settled } = fresh({ ...PROD, SENTRY_DSN: 'https://key@sentry.io/1' })
			await askAction({ request: browser().request('/forgot-password', { email: user.email }), params: {}, context })
			await settled()
			vi.unstubAllGlobals()
			expect(reports).toHaveLength(1)
			expect(reports[0]).toContain('https://sentry.io/api/1/store/')
			expect(reports[0]).toContain('Password reset email failed')
			const errors = vi.mocked(console.error).mock.calls.flat().map(String).join(' ')
			expect(errors).toContain('not verified: [address]')
			for (const secret of [user.email, lastToken(user.email)]) expect(`${reports.join(' ')} ${errors}`).not.toContain(secret)
		})
	})

	it('does not bring a link back for a password changed while the email was on its way', async () => {
		const user = await passwordUser()
		ses.send.mockImplementationOnce(async () => {
			await resetPassword(prisma, await createReset(prisma, user.email), NEW_PASSWORD)
			return { MessageId: '1' }
		})
		await ask(browser(), user.email)
		expect(await check(lastToken(user.email))).toEqual({ status: 'dead' })
	})

	it('never logs the link or token when deployed, all the way to the new password', async () => {
		const user = await passwordUser()
		await ask(browser(), user.email)
		const token = lastToken(user.email)
		await check(token)
		await save(browser(), token)
		await save(browser(), token)
		const methods = [console.log, console.warn, console.error].map(log => vi.mocked(log).mock.calls.flat())
		expect(JSON.stringify(methods)).not.toContain(token)
	})

	it('always links to https when deployed', async () => {
		const user = await passwordUser()
		const { context, settled } = fresh()
		const request = new Request('http://tracker.example/forgot-password', {
			method: 'POST',
			body: jsonToFormData({ email: user.email }),
		})
		await askAction({ request, params: {}, context })
		await settled()
		expect(lastLink(user.email).protocol).toBe('https:')
	})

	it('on the dev server logs the link and sends nothing', async () => {
		vi.stubEnv('DEV', true)
		const user = await passwordUser()
		const { context, settled } = fresh({ ...PROD, ENVIRONMENT: 'dev' })
		await askAction({ request: browser().request('/forgot-password', { email: user.email }), params: {}, context })
		await settled()
		expect(ses.send).not.toHaveBeenCalled()
		const logged = vi.mocked(console.log).mock.calls.flat().map(String).join('\n')
		expect(logged).toMatch(new RegExp(`Password reset link for ${user.email}: ${ORIGIN}/reset-password#[\\w-]{43}`))
	})
})

describe('limits', () => {
	const claim = async (email: string, ip: string, now: Date) =>
		(await claimResetEmail(prisma, { email, ip, secret: 's' }, now)).verdict
	const start = Date.now()
	const at = (minutes: number) => new Date(start + minutes * MINUTE)

	it('sends one a minute to an address, a few an hour and a few more a day, from any IP', async () => {
		const email = newEmail()
		const { perHour, perDay } = RESET_EMAIL_LIMITS.address
		expect(await claim(email, newIp(), at(0))).toBe('send')
		expect(await claim(email, newIp(), at(0.5))).toBe('recent')
		for (let i = 1; i < perHour; i++) expect(await claim(email, newIp(), at(i * 2))).toBe('send')
		expect(await claim(email, newIp(), at(30))).toBe('limited')
		expect(await claim(newEmail(), newIp(), at(30))).toBe('send')
		for (let i = perHour; i < perDay; i++) expect(await claim(email, newIp(), at(i * 61))).toBe('send')
		expect(await claim(email, newIp(), at(perDay * 61))).toBe('limited')
		expect(await claim(email, newIp(), at(24 * 60 + 1))).toBe('send')
	})

	it('leaves the owner a working link for as long as someone else has used up the limit', async () => {
		const user = await passwordUser()
		const { SESSION_SECRET: secret } = z.object({ SESSION_SECRET: z.string() }).parse(fresh().context.cloudflare.env)
		const { perDay } = RESET_EMAIL_LIMITS.address
		const minutesAgo = (minutes: number) => new Date(Date.now() - minutes * MINUTE)
		const askEarlier = (minutes: number) =>
			claimResetEmail(prisma, { email: user.email, ip: newIp(), secret }, minutesAgo(minutes))
		for (let i = perDay - 2; i > 0; i--) expect((await askEarlier(i * 61)).verdict).toBe('send')
		const lifeOf = async () => {
			const { resetExpiresAt } = await stored(user.id)
			return Math.round(((resetExpiresAt?.getTime() ?? 0) - Date.now()) / MINUTE)
		}
		const textOf = () => SentEmail.parse(ses.send.mock.calls.at(-1)?.[0].input).Message.Body.Text.Data

		await ask(browser(), user.email)
		expect(await lifeOf()).toBe(60)
		expect(textOf()).toContain('for 1 hour')
		await prisma.passwordResetAsk.updateMany({ where: { createdAt: { gt: minutesAgo(2) } }, data: { createdAt: minutesAgo(3) } })
		const last = await ask(browser(), user.email)
		expect(last.body).toEqual({ asked: true })
		expect(await lifeOf()).toBe(24 * 60)
		expect(textOf()).toContain('for 24 hours')

		const refused = await ask(browser(), user.email)
		expect(refused.body).toEqual({})
		expect(await check(lastToken(user.email))).toMatchObject({ status: 'open' })
	})

	it('sends a few per IP in ten minutes and a day, to any address', async () => {
		const ip = newIp()
		const { perTenMinutes, perDay } = RESET_EMAIL_LIMITS.ip
		for (let i = 0; i < perTenMinutes; i++) expect(await claim(newEmail(), ip, at(0))).toBe('send')
		expect(await claim(newEmail(), ip, at(1))).toBe('limited')
		expect(await claim(newEmail(), newIp(), at(1))).toBe('send')
		for (let i = perTenMinutes; i < perDay; i++) expect(await claim(newEmail(), ip, at(i * 11))).toBe('send')
		expect(await claim(newEmail(), ip, at(perDay * 11))).toBe('limited')
	})

	it('lets one of a burst through', async () => {
		const email = newEmail()
		const verdicts = await Promise.all(Array.from({ length: 8 }, () => claim(email, newIp(), at(0))))
		expect(verdicts.filter(v => v === 'send')).toHaveLength(1)
	})

	it('keeps no address or IP, and nothing for more than a day', async () => {
		const [email, ip] = [newEmail(), newIp()]
		await claim(email, ip, at(0))
		const rows = await prisma.passwordResetAsk.findMany()
		expect(rows.length).toBeGreaterThan(0)
		expect(JSON.stringify(rows)).not.toContain(email)
		expect(JSON.stringify(rows)).not.toContain(ip)
		await claim(newEmail(), newIp(), at(60 * 24 * 30))
		expect(await prisma.passwordResetAsk.count()).toBe(1)
		await prisma.passwordResetAsk.deleteMany()
	})

	it('keeps the link it just sent working when asked again too soon, and says so when there were too many', async () => {
		const user = await passwordUser()
		await ask(browser(), user.email)
		const token = lastToken(user.email)
		expect((await ask(browser(), user.email)).body).toEqual({ asked: true })
		expect(ses.send).toHaveBeenCalledTimes(1)
		expect(await check(token)).toMatchObject({ status: 'open' })

		const unknown = newEmail()
		for (const email of [user.email, unknown]) {
			const { SESSION_SECRET: secret } = z.object({ SESSION_SECRET: z.string() }).parse(fresh().context.cloudflare.env)
			for (let i = 5; i > 0; i--) {
				await claimResetEmail(prisma, { email, ip: newIp(), secret }, new Date(Date.now() - i * 5 * MINUTE))
			}
			const b = browser()
			expect((await ask(b, email)).body).toEqual({})
			expect(await toastOf(b)).toContain('Too many reset requests')
		}
		expect(ses.send).toHaveBeenCalledTimes(1)
		expect(await check(token)).toMatchObject({ status: 'open' })
	})

	it('counts a whole IPv6 /64 as one, however it is written, and IPv4 by address', () => {
		const from = (ip: string) => clientIp(new Request(ORIGIN, { headers: { 'cf-connecting-ip': ip } }))
		const mine = from('2001:db8:1:2:3:4:5:6')
		for (const ip of ['2001:db8:1:2::', '2001:db8:1:2::9', '2001:db8:1:2:ffff::1']) expect(from(ip)).toBe(mine)
		for (const ip of ['2001:db8:1:3::9', '2001:db8:1::2', '2001:db8::1:2:3:4']) expect(from(ip)).not.toBe(mine)
		expect(from('2001:db8::1')).toBe(from('2001:db8:0:0:9::'))
		expect(from('::1')).toBe(from('0:0:0:0:0:0:0:1'))
		expect(new Set(['10.0.0.1', '10.0.0.2', '::ffff:10.0.0.1', '::ffff:10.0.0.2'].map(from)).size).toBe(4)
	})

	it('limits both pages per IP before touching the database', async () => {
		const b = browser()
		for (let i = 0; i < AUTH_ATTEMPTS_PER_MINUTE; i++) await post(b, { type: 'check', token: 'x' })
		expect((await post(b, { type: 'check', token: 'x' })).status).toBe(429)
		expect((await ask(b, newEmail())).status).toBe(429)
	})
})

describe('the link', () => {
	it('is not used up by opening or checking it, and works once', async () => {
		const user = await passwordUser()
		await ask(browser(), user.email)
		const token = lastToken(user.email)
		const open = { status: 'open', email: user.email, apiKeys: 0, openInvites: 0, googleConnected: false }
		for (let i = 0; i < 2; i++) {
			expect(resetLoader({ request: browser().request('/reset-password'), params: {}, context: fresh().context })).toBeNull()
			expect(await check(token)).toEqual(open)
		}
		expect((await save(browser(), token)).location).toBe('/tracker')
		expect(await check(token)).toEqual({ status: 'dead' })
		const again = browser()
		expect((await save(again, token, 'third password')).body).toEqual({ status: 'dead' })
		expect(await signedInAs(again)).toBeNull()
		expect(await passwordWorks(user.email, NEW_PASSWORD)).toBe(true)
	})

	it('expires after an hour', async () => {
		const user = await passwordUser()
		const now = Date.now()
		const token = z.string().parse(await createReset(prisma, user.email, new Date(now)))
		expect(await findReset(prisma, token, new Date(now + 59 * MINUTE))).not.toBeNull()
		expect(await findReset(prisma, token, new Date(now + 60 * MINUTE))).toBeNull()
		const old = z.string().parse(await createReset(prisma, user.email, new Date(now - 61 * MINUTE)))
		expect((await save(browser(), old)).body).toEqual({ status: 'dead' })
		expect(await passwordWorks(user.email, PASSWORD)).toBe(true)
	})

	it('stops working once a newer one is asked for', async () => {
		const user = await passwordUser()
		const [first, second] = [await createReset(prisma, user.email), await createReset(prisma, user.email)].map(t => String(t))
		expect((await save(browser(), first)).body).toEqual({ status: 'dead' })
		expect((await save(browser(), second)).location).toBe('/tracker')
	})

	it('cannot be made up', async () => {
		const user = await passwordUser()
		await createReset(prisma, user.email)
		const { resetTokenHash } = await stored(user.id)
		for (const token of ['', 'null', 'x'.repeat(43), String(resetTokenHash)])
			expect(await check(token)).toEqual({ status: 'dead' })
		expect((await post(browser(), { type: 'save', token: 'x'.repeat(5000), password: NEW_PASSWORD })).location).toBeNull()
	})

	it('stops working when the address, the password or the Google connection changes', async () => {
		const profile = async (user: { id: string }, body: Record<string, unknown>) => {
			const headers = { Cookie: await sessionCookie(fresh().context, await stored(user.id)) }
			const request = new Request(`${ORIGIN}/profile`, { method: 'POST', body: jsonToFormData(body), headers })
			expect(await profileAction({ request, params: {}, context: fresh().context })).toBeInstanceOf(Response)
		}
		const [moved, changed, googled] = await Promise.all([passwordUser(), passwordUser(), passwordUser()])
		const first = await prisma.user.create({ data: { email: newEmail(), googleId: `g-${++serial}`, password: '' } })
		const users = [moved, changed, googled, first]
		const tokens = await Promise.all(users.map(async user => String(await createReset(prisma, user.email))))
		const update = { type: 'updateProfile', currentPassword: PASSWORD }

		await profile(moved, { ...update, email: newEmail() })
		await profile(changed, { ...update, email: changed.email, newPassword: 'changed here' })
		await profile(first, { type: 'setPassword', newPassword: 'changed here' })
		await resetAndLinkGoogle(prisma, googled.id, { googleId: `g-${++serial}`, email: googled.email, authoritative: true })
		for (const token of tokens) expect(await check(token)).toEqual({ status: 'dead' })
	})
})

describe('setting the password', () => {
	it('ends the old password, sessions, keys and unaccepted invites, keeps projects, and logs this browser in', async () => {
		const user = await passwordUser()
		const elsewhere = await sessionCookie(fresh().context, user)
		const project = await prisma.project.create({ data: { name: 'Kept', userId: user.id, members: ownerMembership(user.id) } })
		const created = await createApiKey(prisma, user, 'agent')
		if (!('apiKey' in created)) throw new Error('expected a key')
		const withKey = () =>
			getApiUser(new Request(ORIGIN, { headers: { Authorization: `Bearer ${created.apiKey}` } }), fresh().context)
		const invite = (email: string, acceptedAt: Date | null) => ({
			projectId: project.id,
			email,
			role: 'owner',
			tokenHash: `${project.id}:${email}`,
			invitedByUserId: user.id,
			expiresAt: new Date(Date.now() + MINUTE),
			acceptedAt,
		})
		await prisma.projectInvite.create({ data: invite('open@example.com', null) })
		await prisma.projectInvite.create({ data: invite('joined@example.com', new Date()) })
		expect(await sessionWorks(elsewhere)).toBe(true)
		expect(await withKey()).not.toBeNull()

		const token = String(await createReset(prisma, user.email))
		expect(await check(token)).toEqual({ status: 'open', email: user.email, apiKeys: 1, openInvites: 1, googleConnected: false })
		const revoked: string[] = []
		const { context, settled } = fresh()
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
		const b = browser()
		const done = await post(b, { type: 'save', token, password: NEW_PASSWORD }, context)
		await settled()

		expect(done.location).toBe('/tracker')
		expect(await signedInAs(b)).toBe(user.email)
		expect(await sessionWorks(elsewhere)).toBe(false)
		expect(await withKey()).toBeNull()
		expect(revoked).toEqual([`${project.id}:${user.id}`])
		expect(await passwordWorks(user.email, PASSWORD)).toBe(false)
		expect(await passwordWorks(user.email, NEW_PASSWORD)).toBe(true)
		const invites = await prisma.projectInvite.findMany({ where: { projectId: project.id } })
		expect(invites.map(i => i.email)).toEqual(['joined@example.com'])
		expect(await prisma.projectMember.count({ where: { projectId: project.id, userId: user.id } })).toBe(1)
	})

	it('gives a Google-only account its first password, saying first that Google will be disconnected', async () => {
		const googleId = `g-${++serial}`
		const user = await prisma.user.create({ data: { email: newEmail(), googleId, password: '' } })
		await ask(browser(), user.email)
		expect(await check(lastToken(user.email))).toMatchObject({ status: 'open', googleConnected: true })
		expect(await stored(user.id)).toMatchObject({ googleId })
		expect((await save(browser(), lastToken(user.email))).location).toBe('/tracker')
		expect(await stored(user.id)).toMatchObject({ googleId: null })
		expect(await passwordWorks(user.email, NEW_PASSWORD)).toBe(true)
	})

	it('is the way out for a Google-connected account whose password someone else set', async () => {
		// They signed up with the address first, so the owner could only connect Google with that password
		const user = await passwordUser()
		const google = { googleId: `g-${++serial}`, email: user.email, authoritative: true }
		expect(await linkGoogle(prisma, user, google)).not.toBeNull()
		await createApiKey(prisma, user, 'theirs')
		const theirSession = await sessionCookie(fresh().context, user)
		expect(await sessionWorks(theirSession)).toBe(true)
		expect(await passwordWorks(user.email, PASSWORD)).toBe(true)

		const b = browser()
		await ask(b, user.email)
		expect((await save(b, lastToken(user.email))).location).toBe('/tracker')
		expect(await passwordWorks(user.email, PASSWORD)).toBe(false)
		expect(await sessionWorks(theirSession)).toBe(false)
		expect(await prisma.apiKey.count({ where: { userId: user.id } })).toBe(0)
		expect(await passwordWorks(user.email, NEW_PASSWORD)).toBe(true)
		// Google asks for the new password once, then signs in to the same account
		expect(await matchGoogleAccount(prisma, google)).toEqual({ status: 'confirm', userId: user.id })
		expect(await linkGoogle(prisma, await stored(user.id), google)).not.toBeNull()
		expect(await matchGoogleAccount(prisma, google)).toMatchObject({ status: 'signIn', created: false, user: { id: user.id } })
	})

	it("ends a previous holder's Google sign-in, and does not let their Google account take the address back", async () => {
		const theirs = { googleId: `g-${++serial}`, email: newEmail(), authoritative: false }
		const before = await matchGoogleAccount(prisma, theirs)
		if (before.status !== 'signIn') throw new Error('expected an account')
		await ask(browser(), theirs.email)
		expect((await save(browser(), lastToken(theirs.email))).location).toBe('/tracker')
		expect(await matchGoogleAccount(prisma, theirs)).toEqual({ status: 'confirm', userId: before.user.id })
		expect(await sessionWorks(await sessionCookie(fresh().context, before.user))).toBe(false)
	})

	it('lands where the asking browser was going, only there and only once', async () => {
		const user = await passwordUser()
		const b = browser()
		await ask(b, user.email, '?redirectTo=%2Finvite%2Fabc')
		expect(lastLink(user.email).href).not.toContain('invite')
		expect((await save(b, lastToken(user.email))).location).toBe('/invite/abc')
		expect(b.jar.has('__reset_destination')).toBe(false)

		const token = String(await createReset(prisma, user.email))
		expect((await save(browser(), token)).location).toBe('/tracker')

		const elsewhere = browser()
		await ask(elsewhere, newEmail(), '?redirectTo=%2F%5Cevil.example')
		expect((await save(elsewhere, String(await createReset(prisma, user.email)))).location).toBe('/tracker')

		const forged = browser()
		forged.jar.set('__reset_destination', Buffer.from(JSON.stringify({ redirectTo: '//evil.example' })).toString('base64'))
		expect((await save(forged, String(await createReset(prisma, user.email)))).location).toBe('/tracker')
	})

	it('succeeds even when closing the open boards fails, and logs that', async () => {
		const user = await passwordUser()
		const token = String(await createReset(prisma, user.email))
		const { context, settled } = fresh(PROD, withBroken('ProjectMember'))
		const b = browser()
		expect((await post(b, { type: 'save', token, password: NEW_PASSWORD }, context)).location).toBe('/tracker')
		await settled()
		expect(await signedInAs(b)).toBe(user.email)
		expect(vi.mocked(console.error).mock.calls.flat().map(String).join(' ')).toMatch(
			/Closing open boards failed.*ProjectMember is broken/s,
		)
	})

	it('refuses a short password and keeps the link', async () => {
		const user = await passwordUser()
		const token = String(await createReset(prisma, user.email))
		expect((await save(browser(), token, 'short')).location).toBeNull()
		expect(await check(token)).toMatchObject({ status: 'open' })
	})

	it('finishes on a second try when it stopped halfway', async () => {
		const user = await passwordUser()
		await createApiKey(prisma, user, 'agent')
		const token = String(await createReset(prisma, user.email))
		const failing = prisma.$extends({
			query: {
				apiKey: {
					deleteMany: async () => {
						throw new Error('D1 went away')
					},
				},
			},
		})
		// The extended client has the same models; only its type is its own
		await expect(resetPassword(failing as unknown as PrismaClient, token, NEW_PASSWORD)).rejects.toThrow('D1 went away')
		expect((await save(browser(), token)).location).toBe('/tracker')
		expect(await prisma.apiKey.count({ where: { userId: user.id } })).toBe(0)
	})
})

describe('races', () => {
	const PASSWORDS = ['first one', 'second one']

	it('lets one of two uses of a link win, and its password is the one that works', async () => {
		for (let round = 0; round < 5; round++) {
			const user = await passwordUser()
			const token = String(await createReset(prisma, user.email))
			const results = await Promise.all(PASSWORDS.map(password => resetPassword(prisma, token, password)))
			const winners = PASSWORDS.filter((_, i) => results[i] !== null)
			expect(winners).toHaveLength(1)
			for (const password of PASSWORDS) expect(await passwordWorks(user.email, password)).toBe(winners.includes(password))
		}
	})

	it('lets one win when the second use starts in the middle of the first', async () => {
		const user = await passwordUser()
		const token = String(await createReset(prisma, user.email))
		let second: Awaited<ReturnType<typeof resetPassword>> = null
		const interrupted = prisma.$extends({
			query: {
				apiKey: {
					deleteMany: async ({ args, query }) => {
						second = await resetPassword(prisma, token, 'second one')
						return query(args)
					},
				},
			},
		})
		const first = await resetPassword(interrupted as unknown as PrismaClient, token, 'first one')
		expect(first).toBeNull()
		expect(second).toMatchObject({ id: user.id, sessionVersion: 2 })
		expect(await passwordWorks(user.email, 'second one')).toBe(true)
		expect(await stored(user.id)).toMatchObject({ sessionVersion: 2, resetTokenHash: null })
	})

	it('does nothing when the link is replaced or used while the password is hashed', async () => {
		const user = await passwordUser()
		const token = String(await createReset(prisma, user.email))
		const hash = passwordService.hashPassword.bind(passwordService)
		vi.spyOn(passwordService, 'hashPassword').mockImplementationOnce(async password => {
			const hashed = await hash(password)
			// Long enough for the read beside it to finish
			await new Promise(resolve => setTimeout(resolve, 200))
			await createReset(prisma, user.email)
			return hashed
		})
		expect(await resetPassword(prisma, token, NEW_PASSWORD)).toBeNull()
		expect(await passwordWorks(user.email, PASSWORD)).toBe(true)
	})

	it('ends a login with the old password that was under way', async () => {
		const user = await passwordUser()
		const token = String(await createReset(prisma, user.email))
		vi.spyOn(passwordService, 'verifyPassword').mockImplementationOnce(async () => {
			await resetPassword(prisma, token, NEW_PASSWORD)
			return true
		})
		const { b, location } = await logIn(user.email, PASSWORD)
		expect(location).toBe('/')
		expect(await signedInAs(b)).toBeNull()
	})

	it('stops a Google connection with the old password that was under way', async () => {
		const user = await passwordUser()
		const google = { googleId: `g-${++serial}`, email: user.email, authoritative: false }
		const token = String(await createReset(prisma, user.email))
		vi.spyOn(passwordService, 'verifyPassword').mockImplementationOnce(async () => {
			expect(await resetPassword(prisma, token, NEW_PASSWORD)).not.toBeNull()
			return true
		})
		const b = browser()
		b.take(new Headers({ 'Set-Cookie': await pendingCookie(google, null, fresh().context) }))
		const request = b.request('/auth/google/connect', { type: 'password', password: PASSWORD })
		expect(answer(b, await connectAction({ request, params: {}, context: fresh().context })).location).toBeNull()
		expect(await signedInAs(b)).toBeNull()
		expect(await stored(user.id)).toMatchObject({ googleId: null, sessionVersion: 1 })
	})

	it('removes an API key made while the password is reset', async () => {
		const user = await passwordUser()
		const token = String(await createReset(prisma, user.email))
		const raced = prisma.$extends({
			query: {
				apiKey: {
					create: async ({ args, query }) => {
						await resetPassword(prisma, token, NEW_PASSWORD)
						return query(args)
					},
				},
			},
		})
		expect(await createApiKey(raced as unknown as PrismaClient, user, 'planted')).toEqual({ sessionEnded: true })
		expect(await prisma.apiKey.count({ where: { userId: user.id } })).toBe(0)
	})
})

describe('an invite sent while the password is reset', () => {
	it('is removed again', async () => {
		const user = await passwordUser()
		const project = await prisma.project.create({ data: { name: 'Team', userId: user.id, members: ownerMembership(user.id) } })
		const token = String(await createReset(prisma, user.email))
		const raced = prisma.$extends({
			query: {
				projectInvite: {
					create: async ({ args, query }) => {
						await resetPassword(prisma, token, NEW_PASSWORD)
						return query(args)
					},
				},
			},
		})
		const invite = { projectId: project.id, email: newEmail(), role: 'owner', invitedBy: user, secret: 's' } as const
		expect(await createInvite(raced as unknown as PrismaClient, invite)).toMatchObject({ ok: false })
		expect(await stored(user.id)).toMatchObject({ sessionVersion: 1 })
		expect(await prisma.projectInvite.count({ where: { projectId: project.id } })).toBe(0)
	})
})

describe('from the Connect Google page', () => {
	it('gives someone Google cannot vouch for a way in, back to where they were going, and then connects', async () => {
		const user = await passwordUser()
		const google = { googleId: `g-${++serial}`, email: user.email, authoritative: false }
		const b = browser()
		b.take(new Headers({ 'Set-Cookie': await pendingCookie(google, '/tracker/abc', fresh().context) }))
		const connect = b.request('/auth/google/connect')
		const page = await connectLoader({ request: connect, params: {}, context: fresh().context })
		expect(page).toMatchObject({ canReset: true, redirectTo: '/tracker/abc' })

		await ask(b, user.email, `?${new URLSearchParams({ redirectTo: String(page.redirectTo) }).toString()}`)
		expect((await save(b, lastToken(user.email))).location).toBe('/tracker/abc')
		expect(await stored(user.id)).toMatchObject({ googleId: null })

		const request = b.request('/auth/google/connect', { type: 'password', password: NEW_PASSWORD })
		expect(answer(b, await connectAction({ request, params: {}, context: fresh().context })).location).toBe('/tracker/abc')
		expect(await stored(user.id)).toMatchObject({ googleId: google.googleId })
	})
})

describe('without working email', () => {
	it.each(['SES_AWS_ACCESS_KEY_ID', 'SES_AWS_SECRET_ACCESS_KEY', 'EMAIL_FROM', 'ENVIRONMENT'])(
		'hides the links and is not there: %s',
		async key => {
			const { context } = fresh({ ...PROD, [key]: key === 'ENVIRONMENT' ? 'local' : '' })
			const b = browser()
			b.take(
				new Headers({
					'Set-Cookie': await pendingCookie({ googleId: 'g', email: newEmail(), authoritative: false }, null, context),
				}),
			)
			const args = (path: string, body?: Record<string, unknown>) => ({ request: b.request(path, body), params: {}, context })
			expect((await loginLoader(args('/login'))).canReset).toBe(false)
			expect((await connectLoader(args('/auth/google/connect'))).canReset).toBe(false)
			for (const loader of [askLoader, resetLoader]) {
				expect(() => loader(args('/x'))).toThrow(expect.objectContaining({ status: 404 }))
			}
			await expect(askAction(args('/x', { email: newEmail() }))).rejects.toMatchObject({ status: 404 })
			await expect(resetAction(args('/x', { type: 'check', token: 'x' }))).rejects.toMatchObject({ status: 404 })
		},
	)

	it('shows the links when it works', async () => {
		const args = { request: browser().request('/login'), params: {}, context: fresh().context }
		expect((await loginLoader(args)).canReset).toBe(true)
	})
})

it('keeps both pages out of referrers and caches', () => {
	for (const headers of [askHeaders, resetHeaders]) {
		expect(headers()).toEqual({ 'Referrer-Policy': 'no-referrer', 'Cache-Control': 'no-store' })
	}
})
