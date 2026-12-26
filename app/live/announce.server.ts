import type { PrismaClient } from '@prisma/client'
import type { AppLoadContext } from 'react-router'
import { getPrisma } from '~/utils/db.server'
import { MAX_NAMED_STORIES } from './messages'
import { notifyProject } from './notify.server'

/** The number of the project's last change. Read it before the board: whoever has this number then has every change up to it. */
export async function lastChange(prisma: PrismaClient, projectId: string): Promise<number> {
	return (await prisma.boardChange.findUnique({ where: { projectId }, select: { last: true } }))?.last ?? 0
}

/** Counts one more change, in one statement so no two get the same number. Null when that fails, and boards then reload in full. */
async function countChange(prisma: PrismaClient, projectId: string): Promise<number | null> {
	try {
		const { last } = await prisma.boardChange.upsert({
			where: { projectId },
			create: { projectId, last: 1 },
			update: { last: { increment: 1 } },
			select: { last: true },
		})
		return last
	} catch (error) {
		console.error(`countChange failed (projectId=${projectId}):`, error)
		return null
	}
}

// Boards hear by then, whatever the database does
const COUNT_WITHIN_MS = 2_000

/**
 * The number, or null when it takes too long. One raised after that was never told, so the next change shows every board a gap;
 * and a board that loads in full now starts after the write itself.
 */
async function countInTime(counted: Promise<number | null>): Promise<number | null> {
	let timer: ReturnType<typeof setTimeout> | undefined
	const late = new Promise<null>(resolve => {
		timer = setTimeout(() => resolve(null), COUNT_WITHIN_MS)
	})
	try {
		return await Promise.race([counted, late])
	} finally {
		clearTimeout(timer)
	}
}

/** After the response, via waitUntil so no save waits for it: one number and one message for each project the request changed. */
export function flushProjectChanges(context: AppLoadContext): void {
	const { env, ctx } = context.cloudflare
	const changes = [...context.liveChanges]
	context.liveChanges.clear()
	for (const [projectId, stories] of changes) {
		const announce = async () => {
			const counted = countChange(getPrisma({ context }), projectId)
			ctx.waitUntil(counted)
			const n = await countInTime(counted)
			const isBulk = stories === 'everything' || stories.size > MAX_NAMED_STORIES
			await notifyProject(env, projectId, n === null ? undefined : { n, stories: isBulk ? 'everything' : [...stories] })
		}
		ctx.waitUntil(announce())
	}
}
