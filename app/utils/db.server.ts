import { PrismaD1 } from '@prisma/adapter-d1'
import { PrismaClient } from '@prisma/client'
import { AppLoadContext } from 'react-router'
import { notifyWritesThrough } from '~/live/notify.server'

export type { PrismaClient }

export function getPrisma({ context }: { context: AppLoadContext }) {
	const adapter = new PrismaD1(context.cloudflare.env.DB)
	// const prisma = new PrismaClient()
	const prisma = new PrismaClient({ adapter })
	notifyWritesThrough(prisma, context.liveChanges)
	return prisma
}
