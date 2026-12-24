import { PrismaD1 } from '@prisma/adapter-d1'
import { PrismaClient } from '@prisma/client'
import { AppLoadContext } from 'react-router'
import { notifyWritesThrough } from '~/live/notify.server'
import { prismaClientOptions, reportPrismaEngineWarmup } from '~/utils/prismaEngine.server'
import { queueWebhooksThrough } from '~/webhooks/queue.server'

export type { PrismaClient }

// One client per request, whichever loaders and helpers ask
const clients = new WeakMap<AppLoadContext, PrismaClient>()

export function getPrisma({ context }: { context: AppLoadContext }): PrismaClient {
	const existing = clients.get(context)
	if (existing) return existing
	reportPrismaEngineWarmup()
	const prisma = new PrismaClient(prismaClientOptions(new PrismaD1(context.cloudflare.env.DB)))
	// On the dev server a request that ends mid engine load, having run no query, leaves every later query hanging
	if (import.meta.env.DEV) context.cloudflare.ctx.waitUntil(prisma.$connect())
	notifyWritesThrough(prisma, context.liveChanges)
	queueWebhooksThrough(prisma, context.webhookEvents)
	clients.set(context, prisma)
	return prisma
}
