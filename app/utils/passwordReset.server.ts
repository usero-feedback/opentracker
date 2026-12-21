import type { Prisma, PrismaClient } from '@prisma/client'
import { createCookie, type AppLoadContext } from 'react-router'
import { z } from 'zod'
import { passwordService } from '~/backend/passwordService'
import { NO_RESET, revokeKeysAndInvites } from '~/utils/accountAccess.server'
import { contextToBackendConfig } from '~/utils/backendConfig'
import { getPrisma } from '~/utils/db.server'
import { isEmailConfigured, sendEmailViaSES } from '~/utils/email.server'
import { errorToString } from '~/utils/errorToString'
import { randomToken } from '~/utils/google.server'
import { hashInviteToken as sha256 } from '~/utils/members.server'
import { passwordResetEmail } from '~/utils/password-reset-email'
import { routes } from '~/utils/routes'
import { sendToSentry } from '~/utils/sentryUtils'
import { isSecureEnvironment, type SignedInUser } from '~/utils/session.server'

const MINUTE_MS = 60 * 1000
const HOUR_MS = 60 * MINUTE_MS
const DAY_MS = 24 * HOUR_MS
export const RESET_LINK_MS = HOUR_MS
const LAST_LINK_MS = DAY_MS

/** Needs working email; the dev server has none and logs the link instead. */
export function canResetPassword(context: AppLoadContext): boolean {
	return import.meta.env.DEV || isEmailConfigured(context)
}

export function requirePasswordReset(context: AppLoadContext): void {
	if (!canResetPassword(context)) throw new Response('Not found', { status: 404 })
}

/** For both pages: nothing they link to or load learns their address, and no cache keeps them. */
export const privatePageHeaders = { 'Referrer-Policy': 'no-referrer', 'Cache-Control': 'no-store' }

export const RESET_EMAIL_LIMITS = { address: { perHour: 5, perDay: 10 }, ip: { perTenMinutes: 10, perDay: 50 } } as const

/** recent: this address got one in the last minute, and its link still works. */
export type ResetEmailVerdict = { verdict: 'send'; askId: string; linkMs: number } | { verdict: 'recent' | 'limited' }

/** Counts the same for an address without an account, so the limits don't tell which have one. */
export async function claimResetEmail(
	prisma: PrismaClient,
	{ email, ip, secret }: { email: string; ip: string; secret: string },
	now = new Date(),
): Promise<ResetEmailVerdict> {
	const [emailHash, ipHash] = await Promise.all([
		sha256(`${secret}:password-reset-email:${email}`),
		sha256(`${secret}:password-reset-ip:${ip}`),
	])
	const ago = (ms: number) => new Date(now.getTime() - ms)
	const asked = await prisma.passwordResetAsk.create({ data: { emailHash, ipHash, createdAt: now }, select: { id: true } })
	// Only asks logged up to this one count, so of a burst sent at once the first goes out
	const countSince = (who: Prisma.PasswordResetAskWhereInput, ms: number) =>
		prisma.passwordResetAsk.count({
			where: { ...who, OR: [{ createdAt: { gt: ago(ms), lt: now } }, { createdAt: now, id: { lte: asked.id } }] },
		})
	const [lastMinute, addressHour, addressDay, ipTen, ipDay] = await Promise.all([
		countSince({ emailHash }, MINUTE_MS),
		countSince({ emailHash }, HOUR_MS),
		countSince({ emailHash }, DAY_MS),
		countSince({ ipHash }, 10 * MINUTE_MS),
		countSince({ ipHash }, DAY_MS),
		prisma.passwordResetAsk.deleteMany({ where: { createdAt: { lte: ago(DAY_MS) } } }),
	])
	const { address, ip: perIp } = RESET_EMAIL_LIMITS
	const limited =
		addressHour > address.perHour || addressDay > address.perDay || ipTen > perIp.perTenMinutes || ipDay > perIp.perDay
	if (!limited && lastMinute === 1) {
		// Works until this address may ask again, so using up its limit can't lock the owner out
		const linkMs = addressDay === address.perDay ? LAST_LINK_MS : RESET_LINK_MS
		return { verdict: 'send', askId: asked.id, linkMs }
	}
	await prisma.passwordResetAsk.deleteMany({ where: { id: asked.id } })
	return { verdict: limited ? 'limited' : 'recent' }
}

/** Makes this the account's one working link, unless its address or password changed since it was read. */
export async function saveReset(
	prisma: PrismaClient,
	account: { id: string; email: string; sessionVersion: number },
	token: string,
	linkMs: number,
	now = new Date(),
): Promise<void> {
	const { id, email, sessionVersion } = account
	await prisma.user.updateMany({
		where: { id, email, sessionVersion },
		data: { resetTokenHash: await sha256(token), resetExpiresAt: new Date(now.getTime() + linkMs) },
	})
}

/** Run after the response, whose timing then says nothing about the account. Never throws. */
export async function sendResetEmail(
	email: string,
	{ askId, linkMs }: { askId: string; linkMs: number },
	request: Request,
	context: AppLoadContext,
): Promise<void> {
	const prisma = getPrisma({ context })
	try {
		const account = await prisma.user.findUnique({ where: { email }, select: { id: true, email: true, sessionVersion: true } })
		if (!account) return
		const token = randomToken()
		// Browsers never send the part after #, so the token stays out of request logs and referrers
		const url = new URL(`${routes.resetPassword}#${token}`, request.url)
		if (!import.meta.env.DEV) url.protocol = 'https:'
		const accepted = await sendEmailViaSES(
			{ to: email, ...passwordResetEmail(url.href, linkMs === LAST_LINK_MS ? '24 hours' : '1 hour') },
			context,
		)
		if (!accepted && !import.meta.env.DEV) throw new Error('SES did not accept it')
		// Saved last, so when sending fails the link before this one keeps working
		await saveReset(prisma, account, token, linkMs)
		if (import.meta.env.DEV) console.log(`Password reset link for ${email}: ${url.href}`)
	} catch (error) {
		const message = `Password reset email failed: ${errorToString(error)}`.replaceAll(email, '[address]')
		console.warn(message)
		const { sentryDsn } = contextToBackendConfig(context)
		await Promise.allSettled([
			letRetry(prisma, askId),
			// Directly, since console.error only reaches Sentry once this isolate has rendered a page
			sentryDsn ? sendToSentry([message], sentryDsn) : undefined,
		])
	}
}

/** Lifts the one-a-minute limit. The ask still counts for the others, or they would tell which addresses have an account. */
async function letRetry(prisma: PrismaClient, askId: string): Promise<void> {
	await prisma.passwordResetAsk.updateMany({ where: { id: askId }, data: { createdAt: new Date(Date.now() - MINUTE_MS) } })
}

export interface OpenReset {
	id: string
	email: string
	sessionVersion: number
	apiKeys: number
	openInvites: number
	googleConnected: boolean
}

/** The account a link opens, without using the link up; null when it is used, replaced, expired or made up. */
export async function findReset(prisma: PrismaClient, token: string, now = new Date()): Promise<OpenReset | null> {
	const user = await prisma.user.findUnique({
		where: { resetTokenHash: await sha256(token), resetExpiresAt: { gt: now } },
		select: {
			id: true,
			email: true,
			sessionVersion: true,
			googleId: true,
			_count: { select: { apiKeys: true, sentInvites: { where: { acceptedAt: null } } } },
		},
	})
	if (!user) return null
	const { _count, googleId, ...account } = user
	return { ...account, apiKeys: _count.apiKeys, openInvites: _count.sentInvites, googleConnected: googleId !== null }
}

/** Sets the password and ends every other way in; null when the link doesn't work. */
export async function resetPassword(prisma: PrismaClient, token: string, newPassword: string): Promise<SignedInUser | null> {
	const [account, password] = await Promise.all([findReset(prisma, token), passwordService.hashPassword(newPassword)])
	if (!account) return null
	const { id, email, sessionVersion } = account
	const { count } = await prisma.user.updateMany({
		where: { id, sessionVersion, resetTokenHash: await sha256(token) },
		// Google too: the address may have had another holder, whose Google account is the one connected
		data: { password, googleId: null, sessionVersion: { increment: 1 } },
	})
	if (count === 0) return null
	// D1 has no transactions, so the link is used up last: after a failure here it still works and finishes the job
	await revokeKeysAndInvites(prisma, id)
	const user = { id, email, sessionVersion: sessionVersion + 1 }
	// Of two uses at once, the later to set its password raised the version, and only that one gets past here
	const used = await prisma.user.updateMany({ where: { id, sessionVersion: user.sessionVersion }, data: NO_RESET })
	return used.count > 0 ? user : null
}

// Kept in the asking browser, not in the email, so nobody can choose where someone else's link leads
function destinationCookie(context: AppLoadContext) {
	const name = '__reset_destination'
	return createCookie(name, {
		httpOnly: true,
		sameSite: 'lax',
		secure: isSecureEnvironment(context),
		path: '/',
		maxAge: RESET_LINK_MS / 1000,
		secrets: [`${contextToBackendConfig(context).sessionSecret}:${name}`],
	})
}

export const rememberDestination = (redirectTo: string | null, context: AppLoadContext): Promise<string> =>
	destinationCookie(context).serialize({ redirectTo })

export const forgetDestination = (context: AppLoadContext): Promise<string> =>
	destinationCookie(context).serialize('', { maxAge: 0 })

export async function readDestination(request: Request, context: AppLoadContext): Promise<string | null> {
	const value: unknown = await destinationCookie(context).parse(request.headers.get('Cookie'))
	return z.object({ redirectTo: z.string().nullable() }).safeParse(value).data?.redirectTo ?? null
}
