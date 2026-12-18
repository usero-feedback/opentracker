import { Prisma, type PrismaClient } from '@prisma/client'
import { MAX_LOGGED } from './log.server'
import { webhookUrlError, type UrlRules } from './url'

export const MAX_WEBHOOKS = 10
export const MAX_PER_HOST = 3
const SLOTS = Array.from({ length: MAX_WEBHOOKS }, (_, i) => i + 1)

/** For the settings page; the secret never leaves the server again after it is made. */
export function listWebhooks(prisma: PrismaClient, projectId: string) {
	return prisma.webhook.findMany({
		where: { projectId },
		orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
		select: {
			id: true,
			url: true,
			lastStatus: true,
			lastError: true,
			lastSentAt: true,
			disabledAt: true,
			deliveries: {
				orderBy: [{ sentAt: 'desc' }, { id: 'desc' }],
				take: MAX_LOGGED,
				select: { id: true, event: true, status: true, error: true, sentAt: true },
			},
		},
	})
}

export type WebhookSummary = Awaited<ReturnType<typeof listWebhooks>>[number]

function newSecret(): string {
	const bytes = crypto.getRandomValues(new Uint8Array(32))
	return `whsec_${[...bytes].map(byte => byte.toString(16).padStart(2, '0')).join('')}`
}

const hostOf = (url: string) => new URL(url).hostname.replace(/\.+$/, '')

// From Prisma, or straight from the D1 driver
function isSlotTaken(error: unknown): boolean {
	if (error instanceof Prisma.PrismaClientKnownRequestError) return error.code === 'P2002'
	return error instanceof Error && /UNIQUE constraint failed: .*\.slot\b/.test(error.message)
}

export async function addWebhook(
	prisma: PrismaClient,
	projectId: string,
	input: string,
	rules: UrlRules,
): Promise<{ ok: true; url: string; secret: string } | { ok: false; error: string }> {
	const refusal = webhookUrlError(input, rules)
	if (refusal) return { ok: false, error: refusal }
	const url = new URL(input).href
	const secret = newSecret()
	// Adds at the same moment pick the same slot; the unique index lets one in and the others check again
	for (let attempt = 0; attempt <= MAX_WEBHOOKS; attempt++) {
		const existing = await prisma.webhook.findMany({ where: { projectId }, select: { url: true, slot: true } })
		if (existing.some(hook => hook.url === url)) return { ok: false, error: 'That URL is already a webhook here.' }
		const taken = new Set(existing.map(hook => hook.slot))
		const slot = SLOTS.find(n => !taken.has(n))
		if (slot === undefined) {
			return { ok: false, error: `A project can have ${MAX_WEBHOOKS} webhooks. Delete one to add another.` }
		}
		if (existing.filter(hook => hostOf(hook.url) === hostOf(url)).length >= MAX_PER_HOST) {
			return { ok: false, error: `A project can have ${MAX_PER_HOST} webhooks on one host. Delete one to add another.` }
		}
		try {
			await prisma.webhook.create({ data: { projectId, slot, url, secret } })
			return { ok: true, url, secret }
		} catch (error) {
			if (!isSlotTaken(error)) throw error
		}
	}
	return { ok: false, error: 'Others are adding webhooks right now. Try again.' }
}

export async function deleteWebhook(prisma: PrismaClient, projectId: string, id: string): Promise<void> {
	await prisma.webhook.deleteMany({ where: { id, projectId } })
}

/** Turns a webhook back on with a clean count, so it gets the full run of failures again. */
export async function enableWebhook(prisma: PrismaClient, projectId: string, id: string): Promise<void> {
	await prisma.webhook.updateMany({ where: { id, projectId }, data: { disabledAt: null, failures: 0 } })
}
