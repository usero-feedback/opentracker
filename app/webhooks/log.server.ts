import type { PrismaClient } from '@prisma/client'
import { DELIVERY_ROWS_PER_INSERT, splitEvery } from '~/utils/pivotal-import/chunks'

/** Deliveries kept per webhook. */
export const MAX_LOGGED = 20
// Few enough ids for one DELETE; a burst that leaves more is finished off by the next
const MAX_PRUNED = 80

/** How one event went, after its retries. */
export interface Delivery {
	event: string
	status: number | null
	error: string | null
	sentAt: Date
}

/** Adds a request's deliveries, oldest first, then drops all but the newest; a failure is logged, never thrown. */
export async function logDeliveries(prisma: PrismaClient, webhookId: string, deliveries: Delivery[]): Promise<void> {
	if (deliveries.length === 0) return
	try {
		const rows = deliveries.slice(-MAX_LOGGED).map(delivery => ({ webhookId, ...delivery }))
		for (const part of splitEvery(rows, DELIVERY_ROWS_PER_INSERT)) await prisma.webhookDelivery.createMany({ data: part })
		const old = await prisma.webhookDelivery.findMany({
			where: { webhookId },
			orderBy: [{ sentAt: 'desc' }, { id: 'desc' }],
			skip: MAX_LOGGED,
			take: MAX_PRUNED,
			select: { id: true },
		})
		if (old.length > 0) await prisma.webhookDelivery.deleteMany({ where: { id: { in: old.map(row => row.id) } } })
	} catch (error) {
		console.error(`logDeliveries failed (webhookId=${webhookId}):`, error)
	}
}
