import type { PrismaClient } from '@prisma/client'
import { webhookUrlError, type UrlRules } from './url'

export const MAX_WEBHOOKS = 10

/** For the settings page; the secret never leaves the server again after it is made. */
export function listWebhooks(prisma: PrismaClient, projectId: string) {
	return prisma.webhook.findMany({
		where: { projectId },
		orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
		select: { id: true, url: true, lastStatus: true, lastError: true, lastSentAt: true, disabledAt: true },
	})
}

export type WebhookSummary = Awaited<ReturnType<typeof listWebhooks>>[number]

function newSecret(): string {
	const bytes = crypto.getRandomValues(new Uint8Array(32))
	return `whsec_${[...bytes].map(byte => byte.toString(16).padStart(2, '0')).join('')}`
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
	const existing = await prisma.webhook.findMany({ where: { projectId }, select: { url: true } })
	if (existing.some(hook => hook.url === url)) return { ok: false, error: 'That URL is already a webhook here.' }
	if (existing.length >= MAX_WEBHOOKS) {
		return { ok: false, error: `A project can have ${MAX_WEBHOOKS} webhooks. Delete one to add another.` }
	}
	const secret = newSecret()
	await prisma.webhook.create({ data: { projectId, url, secret } })
	return { ok: true, url, secret }
}

export async function deleteWebhook(prisma: PrismaClient, projectId: string, id: string): Promise<void> {
	await prisma.webhook.deleteMany({ where: { id, projectId } })
}

/** Turns a webhook back on with a clean count, so it gets the full run of failures again. */
export async function enableWebhook(prisma: PrismaClient, projectId: string, id: string): Promise<void> {
	await prisma.webhook.updateMany({ where: { id, projectId }, data: { disabledAt: null, failures: 0 } })
}
