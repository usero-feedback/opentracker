import type { PrismaClient } from '@prisma/client'
import type { AppLoadContext } from 'react-router'
import { contextToBackendConfig } from '~/utils/backendConfig'
import { getPrisma } from '~/utils/db.server'
import { buildPayloads, storySnapshots, type WebhookPayload } from './payload.server'
import type { QueuedEvent } from './queue.server'
import { webhookUrlError, type UrlRules } from './url'

/** Failed deliveries in a row before a webhook is turned off. */
export const MAX_FAILURES = 20
const RETRY_DELAYS_MS = [1_000, 5_000]
const ATTEMPT_TIMEOUT_MS = 10_000
// waitUntil is cut off 30 s after the response, so sending stops with time left to save the result
const BUDGET_MS = 25_000
const MIN_ATTEMPT_MS = 1_000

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

/** "sha256=" and the hex HMAC of the body, as the receiver recomputes it. */
export async function signature(secret: string, body: string): Promise<string> {
	const encoder = new TextEncoder()
	const key = await crypto.subtle.importKey('raw', encoder.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
	const mac = await crypto.subtle.sign('HMAC', key, encoder.encode(body))
	return `sha256=${[...new Uint8Array(mac)].map(byte => byte.toString(16).padStart(2, '0')).join('')}`
}

async function attempt(transport: Transport, url: string, headers: HeadersInit, body: string, ms: number): Promise<Outcome> {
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
		return { ok: false, status: null, error: timedOut ? 'Timed out' : 'No connection' }
	}
}

/** Up to three attempts, fewer when the receiver is slow enough to run out the request's time. */
export async function sendWithRetry(
	transport: Transport,
	hook: { url: string; secret: string },
	payload: WebhookPayload,
	deadline: number,
): Promise<Outcome> {
	const body = JSON.stringify(payload)
	const headers = {
		'content-type': 'application/json',
		'user-agent': 'opentracker',
		'x-opentracker-signature': await signature(hook.secret, body),
	}
	let outcome: Outcome = { ok: false, status: null, error: 'Timed out' }
	for (const delay of [0, ...RETRY_DELAYS_MS]) {
		const left = deadline - transport.now() - delay
		if (left < MIN_ATTEMPT_MS) break
		if (delay > 0) await transport.sleep(delay)
		outcome = await attempt(transport, hook.url, headers, body, Math.min(ATTEMPT_TIMEOUT_MS, left))
		if (outcome.ok) break
	}
	return outcome
}

/** updateMany, so a webhook deleted mid-delivery is no error. */
export async function recordOutcome(prisma: PrismaClient, id: string, outcome: Outcome, at: Date): Promise<void> {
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
			const payloads = buildPayloads(own, project, await storySnapshots(prisma, project.id, storyIds), origin)
			await Promise.all(
				project.webhooks.map(async hook => {
					for (const payload of payloads) {
						const refusal = webhookUrlError(hook.url, rules)
						const outcome = refusal
							? { ok: false, status: null, error: refusal }
							: await sendWithRetry(transport, hook, payload, deadline)
						await recordOutcome(prisma, hook.id, outcome, new Date(transport.now()))
					}
				}),
			)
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
