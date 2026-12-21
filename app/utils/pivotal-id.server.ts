import type { AppLoadContext } from 'react-router'
import type { PrismaClient } from '@prisma/client'
import { getPrisma } from './db.server'
import { readChunks } from './id-chunks'
import { importedPivotalId } from './pivotal-id'
import { splitEvery } from './pivotal-import/chunks'

// One UPDATE a story, since each gets its own value. Cloudflare's free plan runs 50 queries a request, and a board uses about 30
export const FILL_BATCH = 15
// A Worker holds six connections open at once
const UPDATES_AT_ONCE = 6
// More than any real project has with one id
const MATCHES = 20

/** Not written since this time was read. A range, because times stored in another format never equal the one Prisma sends. */
const unchangedSince = (read: Date) => ({ lt: new Date(read.getTime() + 1) })

/** Gives the next batch of a project's older imported stories the Pivotal id their description names. */
export async function fillPivotalIds(prisma: PrismaClient, projectId: string): Promise<void> {
	const project = await prisma.project.findUnique({
		where: { id: projectId },
		select: { pivotalIdsFrom: true, updatedAt: true },
	})
	if (!project || project.pivotalIdsFrom === null) return
	const from = project.pivotalIdsFrom
	const stories = await prisma.story.findMany({
		where: { projectId, number: { gte: from }, pivotalId: null, description: { contains: 'Pivotal #' } },
		orderBy: { number: 'asc' },
		take: FILL_BATCH,
		select: { id: true, number: true, description: true, updatedAt: true },
	})
	const named = stories.flatMap(story => {
		const pivotalId = importedPivotalId(story.description)
		return pivotalId === null ? [] : [{ id: story.id, pivotalId, updatedAt: story.updatedAt }]
	})
	for (const group of splitEvery(named, UPDATES_AT_ONCE)) {
		await Promise.all(
			group.map(async ({ id, pivotalId, updatedAt }) => {
				// Nobody edited the story, so its updatedAt stays
				const kept = await prisma.story.updateMany({
					where: { id, pivotalId: null, updatedAt: unchangedSince(updatedAt) },
					data: { pivotalId, updatedAt },
				})
				// Edited since the read: it gets its id now and a new time, so a story that keeps changing holds nothing up
				if (kept.count === 0) await prisma.story.updateMany({ where: { id, pivotalId: null }, data: { pivotalId } })
			}),
		)
	}
	// Only once every write above has landed: one that threw leaves the cursor, and the next load takes up what is left
	const last = stories.at(-1)
	const pivotalIdsFrom = last && stories.length === FILL_BATCH ? last.number + 1 : null
	const moved = await prisma.project.updateMany({
		where: { id: projectId, pivotalIdsFrom: from, updatedAt: unchangedSince(project.updatedAt) },
		data: { pivotalIdsFrom, updatedAt: project.updatedAt },
	})
	if (moved.count === 0)
		await prisma.project.updateMany({ where: { id: projectId, pivotalIdsFrom: from }, data: { pivotalIdsFrom } })
}

/** After the response. Call it once the request's own reads are done, so it only ever spends queries they left. */
export function fillPivotalIdsLater(context: AppLoadContext, projectId: string): void {
	const fill = fillPivotalIds(getPrisma({ context }), projectId).catch((error: unknown) =>
		console.error(`fillPivotalIds failed (projectId=${projectId}):`, error),
	)
	context.cloudflare.ctx.waitUntil(fill)
}

/** Stories in these projects with one of these Pivotal ids, lowest number first, filled in yet or not. */
async function withPivotalId(prisma: PrismaClient, projectIds: readonly string[], pivotalIds: readonly string[]) {
	const select = { id: true, projectId: true, number: true, pivotalId: true } as const
	const [stories, unfilled] = await Promise.all([
		readChunks(projectIds, ids =>
			// Sorted below: ORDER BY number would make SQLite walk every story by number instead of using the id's index
			prisma.story.findMany({ where: { projectId: { in: ids }, pivotalId: { in: [...pivotalIds] } }, select }),
		),
		readChunks(projectIds, ids =>
			prisma.project.findMany({ where: { id: { in: ids }, pivotalIdsFrom: { not: null } }, select: { id: true } }),
		),
	])
	const named = await readChunks(
		unfilled.map(p => p.id),
		ids =>
			prisma.story.findMany({
				where: {
					projectId: { in: ids },
					pivotalId: null,
					OR: pivotalIds.map(id => ({ description: { contains: `Pivotal #${id}` } })),
				},
				select: { ...select, description: true },
			}),
	)
	const imported = named
		.map(({ description, ...story }) => ({ ...story, pivotalId: importedPivotalId(description) }))
		.filter(s => s.pivotalId !== null && pivotalIds.includes(s.pivotalId))
	return [...stories, ...imported].sort((a, b) => a.number - b.number)
}

/** The stories an id names in one project: the one with that number here first, then any with it as their Pivotal id. */
export async function storyIdsFor(prisma: PrismaClient, projectId: string, id: string): Promise<string[]> {
	return (await storyIdsForEach(prisma, projectId, [id])).get(id) ?? []
}

/** The same for several ids at once, by id; at most about 40, for D1's bound values. */
export async function storyIdsForEach(
	prisma: PrismaClient,
	projectId: string,
	ids: readonly string[],
): Promise<Map<string, string[]>> {
	// Past the column's range there is nothing to find, and asking would throw
	const numbers = ids.map(Number).filter(number => number <= 2 ** 31 - 1)
	const [numbered, fromPivotal] = await Promise.all([
		numbers.length === 0
			? []
			: prisma.story.findMany({ where: { projectId, number: { in: numbers } }, select: { id: true, number: true } }),
		withPivotalId(prisma, [projectId], ids),
	])
	return new Map(
		ids.map(id => {
			const named = [...numbered.filter(s => s.number === Number(id)), ...fromPivotal.filter(s => s.pivotalId === id)]
			return [id, [...new Set(named.map(s => s.id))].slice(0, MATCHES)]
		}),
	)
}

/** The story with this Pivotal id in this person's projects; in several, the project someone worked in last. */
export async function findPivotalStory(
	prisma: PrismaClient,
	userId: string,
	pivotalId: string,
): Promise<{ projectId: string; number: number } | null> {
	const memberships = await prisma.projectMember.findMany({ where: { userId }, select: { projectId: true } })
	const stories = await withPivotalId(
		prisma,
		memberships.map(m => m.projectId),
		[pivotalId],
	)
	const byProject = new Map<string, { projectId: string; number: number }>()
	for (const { projectId, number } of stories) if (!byProject.has(projectId)) byProject.set(projectId, { projectId, number })
	const candidates = [...byProject.values()]
	if (candidates.length <= 1) return candidates[0] ?? null
	const latest = await Promise.all(
		candidates.map(async story => {
			const event = await prisma.storyEvent.findFirst({
				where: { projectId: story.projectId },
				orderBy: { createdAt: 'desc' },
				select: { createdAt: true },
			})
			return { story, at: event?.createdAt.getTime() ?? 0 }
		}),
	)
	return latest.reduce((best, next) => (next.at > best.at ? next : best)).story
}
