import type { PrismaClient } from '@prisma/client'
import type { AppLoadContext } from 'react-router'
import { contextToBackendConfig } from '~/utils/backendConfig'
import { getPrisma } from '~/utils/db.server'
import { logDeliveries, type Delivery } from './log.server'
import { actorNames, buildPayloads, capPayloads, storySnapshots, type WebhookPayload } from './payload.server'
import type { QueuedEvent } from './queue.server'
import { webhookUrlError, type UrlRules } from './url'
import { hourOf, releasePosts, reservePosts } from './usage.server'

/** Requests whose last delivery failed, in a row, before a webhook is turned off. */
export const MAX_FAILURES = 20
const RETRY_DELAYS_MS = [1_000, 5_000]
const ATTEMPT_TIMEOUT_MS = 10_000
// waitUntil is cut off 30 s after the response, so sending stops with time left to save the result
const BUDGET_MS = 25_000
const MIN_ATTEMPT_MS = 1_000
// Across every project and webhook, to stay under the Worker's subrequest limit
const MAX_POSTS_PER_REQUEST = 600
// Workers hold a seventh fetch back, which would run down its timeout before it starts
const MAX_CONNECTIONS = 6

/** The outside world, so tests can fake the network and the clock. */
export interface Transport {
	fetch(url: string, init: RequestInit): Promise<Response>
	sleep(ms: number): Promise<void>
	now(): number
}

const liveTransport: Transport = {
	fetch: (url, init) => fetch(url, init),
	sleep: ms => new Promise(resolve => setTimeout(resolve, ms)),
	now: () => Date.now(),
}

interface Outcome {
	ok: boolean
	status: number | null
	error: string | null
}

/** What every delivery of one request shares. */
interface Sending {
	transport: Transport
	deadline: number
	connect<T>(run: () => Promise<T>): Promise<T>
	/** False once the request or its project may make no more POSTs */
	takePost(retry: boolean): Promise<boolean>
}

/** "sha256=" and the hex HMAC of the body, as the receiver recomputes it. */
export async function signature(secret: string, body: string): Promise<string> {
	const encoder = new TextEncoder()
	const key = await crypto.subtle.importKey('raw', encoder.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
	const mac = await crypto.subtle.sign('HMAC', key, encoder.encode(body))
	return `sha256=${[...new Uint8Array(mac)].map(byte => byte.toString(16).padStart(2, '0')).join('')}`
}

/** Runs at most `size` at once; the rest wait their turn. */
function limiter(size: number): Sending['connect'] {
	let free = size
	const waiting: Array<() => void> = []
	return async run => {
		if (free > 0) free--
		else await new Promise<void>(resolve => waiting.push(resolve))
		try {
			return await run()
		} finally {
			const next = waiting.shift()
			if (next) next()
			else free++
		}
	}
}

/** One POST; null when our deadline cut it short, which says nothing about the receiver. */
async function attempt(
	{ transport, deadline }: Sending,
	url: string,
	headers: HeadersInit,
	body: string,
): Promise<Outcome | null> {
	const ms = Math.min(ATTEMPT_TIMEOUT_MS, deadline - transport.now())
	if (ms < MIN_ATTEMPT_MS) return null
	try {
		const response = await transport.fetch(url, {
			method: 'POST',
			headers,
			body,
			// A redirect could lead somewhere the URL check would refuse
			redirect: 'manual',
			signal: AbortSignal.timeout(ms),
		})
		// Frees the connection; only the status matters
		await response.body?.cancel().catch(() => {})
		const redirected = response.status >= 300 && response.status < 400
		return { ok: response.ok, status: response.status, error: redirected ? 'Redirected' : null }
	} catch (error) {
		const timedOut = error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError')
		if (timedOut && ms < ATTEMPT_TIMEOUT_MS) return null
		return { ok: false, status: null, error: timedOut ? 'Timed out' : 'No connection' }
	}
}

/** Up to three attempts, fewer when the receiver is slow enough to run out the request's time; null when it was never sent. */
async function sendWithRetry(
	sending: Sending,
	hook: { url: string; secret: string },
	payload: WebhookPayload,
): Promise<Outcome | null> {
	const body = JSON.stringify(payload)
	const headers = {
		'content-type': 'application/json',
		'user-agent': 'opentracker',
		'x-opentracker-signature': await signature(hook.secret, body),
	}
	let outcome: Outcome | null = null
	for (const delay of [0, ...RETRY_DELAYS_MS]) {
		if (sending.deadline - sending.transport.now() - delay < MIN_ATTEMPT_MS || !(await sending.takePost(delay > 0))) break
		if (delay > 0) await sending.transport.sleep(delay)
		const result = await sending.connect(() => attempt(sending, hook.url, headers, body))
		if (result === null) break
		outcome = result
		if (outcome.ok) break
	}
	return outcome
}

interface Sent {
	/** The last delivery made speaks for the request; null when there was none */
	last: Outcome | null
	deliveries: Delivery[]
}

/** Sends in order until the time or the POSTs run out; events never sent count for nothing. */
async function sendAll(sending: Sending, hook: { url: string; secret: string }, payloads: WebhookPayload[]): Promise<Sent> {
	let last: Outcome | null = null
	const deliveries: Delivery[] = []
	let sentAt = 0
	for (const [index, payload] of payloads.entries()) {
		const outcome = await sendWithRetry(sending, hook, payload)
		if (outcome === null) {
			const unsent = payloads.length - index
			return { last: last?.ok ? { ...last, error: `${unsent} not sent` } : last, deliveries }
		}
		last = outcome
		// At least a millisecond apart, which keeps the order sent
		sentAt = Math.max(sending.transport.now(), sentAt + 1)
		deliveries.push({ event: payload.event, status: outcome.status, error: outcome.error, sentAt: new Date(sentAt) })
	}
	return { last, deliveries }
}

/** updateMany, so a webhook deleted mid-delivery is no error. */
async function recordOutcome(prisma: PrismaClient, id: string, outcome: Outcome, at: Date): Promise<void> {
	const last = { lastStatus: outcome.status, lastError: outcome.error, lastSentAt: at }
	if (outcome.ok) {
		await prisma.webhook.updateMany({ where: { id }, data: { ...last, failures: 0 } })
		return
	}
	await prisma.webhook.updateMany({ where: { id }, data: { ...last, failures: { increment: 1 } } })
	await prisma.webhook.updateMany({
		where: { id, disabledAt: null, failures: { gte: MAX_FAILURES } },
		data: { disabledAt: at },
	})
}

/** Sends a request's changes to each project's webhooks, in order per webhook. */
export async function sendQueued(
	prisma: PrismaClient,
	events: QueuedEvent[],
	{ origin, rules, transport = liveTransport }: { origin: string; rules: UrlRules; transport?: Transport },
): Promise<void> {
	const deadline = transport.now() + BUDGET_MS
	const hour = hourOf(transport.now())
	const connect = limiter(MAX_CONNECTIONS)
	let requestPosts = 0
	const projects = await prisma.project.findMany({
		where: { id: { in: [...new Set(events.map(e => e.projectId))] }, webhooks: { some: { disabledAt: null } } },
		select: {
			id: true,
			name: true,
			estimateBugsAndChores: true,
			webhooks: { where: { disabledAt: null }, select: { id: true, url: true, secret: true } },
		},
	})
	await Promise.all(
		projects.map(async project => {
			const own = events.filter(e => e.projectId === project.id)
			const storyIds = own.flatMap(e => (e.kind === 'story' || e.kind === 'comment' ? [e.storyId] : []))
			const [stories, names] = await Promise.all([
				storySnapshots(prisma, project.id, storyIds),
				actorNames(prisma, project.id, own),
			])
			const payloads = capPayloads(buildPayloads(own, project, stories, names, origin))
			if (payloads.length === 0) return

			const planned = project.webhooks.length * payloads.length
			const allowance = await reservePosts(prisma, project.id, planned, hour)
			if (allowance === 0) return
			let firstTries = 0
			const takePost = async (retry: boolean) => {
				if (requestPosts >= MAX_POSTS_PER_REQUEST || (!retry && firstTries >= allowance)) return false
				requestPosts++
				if (!retry) firstTries++
				// Only first tries were reserved up front
				if (!retry) return true
				try {
					return (await reservePosts(prisma, project.id, 1, hourOf(transport.now()))) === 1
				} catch (error) {
					// Costs this retry, not the other webhooks' deliveries
					console.error(`Reserving a webhook retry failed (projectId=${project.id}):`, error)
					return false
				}
			}
			const sending: Sending = { transport, deadline, connect, takePost }
			try {
				await Promise.all(
					project.webhooks.map(async hook => {
						const refusal = webhookUrlError(hook.url, rules)
						if (refusal) {
							const at = new Date(transport.now())
							await recordOutcome(prisma, hook.id, { ok: false, status: null, error: refusal }, at)
							return
						}
						const { last, deliveries } = await sendAll(sending, hook, payloads)
						if (last) await recordOutcome(prisma, hook.id, last, new Date(transport.now()))
						await logDeliveries(prisma, hook.id, deliveries)
					}),
				)
			} finally {
				await releasePosts(prisma, project.id, planned - firstTries, hour)
			}
		}),
	)
}

export function urlRules(request: Request, context: AppLoadContext): UrlRules {
	return {
		dev: import.meta.env.DEV,
		ownHosts: [new URL(request.url).host, new URL(contextToBackendConfig(context).dashboardUrl).host],
	}
}

/** After the response, via waitUntil: never delays or fails the request that made the changes. */
export function flushWebhooks(request: Request, context: AppLoadContext): void {
	const events = context.webhookEvents.splice(0)
	if (events.length === 0) return
	const send = async () => {
		const { origin } = new URL(request.url)
		await sendQueued(getPrisma({ context }), events, { origin, rules: urlRules(request, context) })
	}
	context.cloudflare.ctx.waitUntil(send().catch(error => console.error('flushWebhooks failed:', error)))
}
