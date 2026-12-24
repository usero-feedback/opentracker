import { Prisma, type PrismaClient } from '@prisma/client'
import { MAX_BLOCKERS, storyName, waitChain, waitsOf, type StoryBlocker, type Waits } from './blockers'
import { readChunks } from './id-chunks'
import type { StoryChange } from './story-events.server'
import type { StoryParam } from './story-link'
import { SETTLED_STATES } from './story-position'
import type { StoryState } from './tracker-db.server'

/** A blocker still in the way. The project is checked on both, as a move by an older version leaves its rows behind. */
export function openBlocker(projectId: string): Prisma.StoryBlockerWhereInput {
	return { projectId, blocker: { projectId, state: { notIn: [...SETTLED_STATES] } } }
}

/** Stories nothing blocks: no note, and no open blocker. */
export function notBlocked(projectId: string): Prisma.StoryWhereInput {
	return { blockedReason: null, blockedBy: { none: openBlocker(projectId) } }
}

const BLOCKER_SELECT = {
	storyId: true,
	projectId: true,
	blocker: { select: { id: true, number: true, title: true, state: true, projectId: true } },
} as const

interface BlockerRow {
	storyId: string
	projectId: string
	story?: { projectId: string }
	blocker: { id: string; number: number; title: string; state: string; projectId: string }
}

function byStory(rows: readonly BlockerRow[]): Map<string, StoryBlocker[]> {
	const blockers = new Map<string, StoryBlocker[]>()
	for (const { storyId, projectId, story, blocker } of rows) {
		if (blocker.projectId !== projectId || (story && story.projectId !== projectId)) continue
		const { id, number, title, state } = blocker
		const own = blockers.get(storyId) ?? []
		blockers.set(storyId, own)
		own.push({ id, number, title, state: state as StoryState })
	}
	for (const own of blockers.values()) own.sort((a, b) => a.number - b.number)
	return blockers
}

/** What every story in these projects waits for, by story id: one short index range each, however many stories there are. */
export async function projectBlockers(prisma: PrismaClient, projectIds: readonly string[]): Promise<Map<string, StoryBlocker[]>> {
	const rows = await readChunks(projectIds, chunk =>
		prisma.storyBlocker.findMany({ where: { projectId: { in: chunk } }, select: BLOCKER_SELECT }),
	)
	return byStory(rows)
}

/** The same for just these stories. */
export async function storyBlockers(prisma: PrismaClient, storyIds: readonly string[]): Promise<Map<string, StoryBlocker[]>> {
	const rows = await readChunks(storyIds, chunk =>
		prisma.storyBlocker.findMany({
			where: { storyId: { in: chunk } },
			select: { ...BLOCKER_SELECT, story: { select: { projectId: true } } },
		}),
	)
	return byStory(rows)
}

/** The stories with what each waits for; one that waits for nothing is left as it is, so a big board stays small. */
export function withBlockers<T extends { id: string }>(
	stories: readonly T[],
	blockers: ReadonlyMap<string, StoryBlocker[]>,
): Array<T & { blockers?: StoryBlocker[] }> {
	return stories.map(story => {
		const own = blockers.get(story.id)
		return own ? { ...story, blockers: own } : story
	})
}

export async function projectWaits(prisma: PrismaClient, projectId: string): Promise<Waits<string>> {
	const rows = await prisma.storyBlocker.findMany({ where: { projectId }, select: { storyId: true, blockerId: true } })
	return waitsOf(rows.map(r => [r.storyId, r.blockerId] as const))
}

const TOO_MANY = `A story can wait for at most ${MAX_BLOCKERS} others.`

type StoryName = { id: string; number: number }
export type BlockerRefusal = { ok: false; error: string; status: 400 | 404 | 409 }
/** Checked and ready to write. */
export interface BlockerPlan {
	ok: true
	add: StoryName[]
	remove: StoryName[]
}

const refuse = (status: BlockerRefusal['status'], error: string): BlockerRefusal => ({ ok: false, error, status })

/** "TR-8 already waits for TR-6, which waits for TR-5"; a long chain is cut in the middle. */
function chainText(numbers: readonly number[]): string {
	const names = numbers.map(storyName)
	const [first, ...rest] = names
	const steps = rest.length <= 4 ? rest : [...rest.slice(0, 2), `${rest.length - 3} more`, ...rest.slice(-1)]
	return `${first} already waits for ${steps.join(', which waits for ')}`
}

/** Another add at the same time can take the last place after both were checked; whoever sees too many takes theirs back. */
async function limitRefusal(prisma: PrismaClient, storyId: string, plan: BlockerPlan): Promise<BlockerRefusal | null> {
	const now = (await storyBlockers(prisma, [storyId])).get(storyId) ?? []
	const staying = now.filter(b => !plan.remove.some(r => r.id === b.id))
	return staying.length > MAX_BLOCKERS ? refuse(409, TOO_MANY) : null
}

async function loopRefusal(
	prisma: PrismaClient,
	projectId: string,
	story: StoryName,
	added: readonly StoryName[],
): Promise<BlockerRefusal | null> {
	const waits = await projectWaits(prisma, projectId)
	for (const blocker of added) {
		const chain = waitChain(waits, blocker.id, story.id)
		if (!chain) continue
		const rows = await readChunks(chain, ids =>
			prisma.story.findMany({ where: { projectId, id: { in: ids } }, select: { id: true, number: true } }),
		)
		const numbers = new Map(rows.map(r => [r.id, r.number]))
		const names = chain.flatMap(id => numbers.get(id) ?? [])
		return refuse(
			409,
			`${storyName(story.number)} can't wait for ${storyName(blocker.number)}: ${chainText(names)}, so they would wait for each other.`,
		)
	}
	return null
}

/**
 * Checks a change to what a story waits for, writing nothing: every id must be a story in this project, never the story itself,
 * and never one that already waits for it. Accepted and closed blockers count for loops too, since undoing either opens them again.
 */
export async function planBlockers(
	prisma: PrismaClient,
	projectId: string,
	storyId: string,
	change: { set: readonly string[] } | { add: StoryParam },
): Promise<BlockerPlan | BlockerRefusal> {
	const story = await prisma.story.findFirst({ where: { id: storyId, projectId }, select: { id: true, number: true } })
	if (!story) return refuse(404, 'Story not found')
	const current = (await storyBlockers(prisma, [storyId])).get(storyId) ?? []

	let wanted: StoryName[]
	if ('set' in change) {
		const ids = [...new Set(change.set)]
		wanted = await readChunks(ids, chunk =>
			prisma.story.findMany({ where: { projectId, id: { in: chunk } }, select: { id: true, number: true } }),
		)
		const missing = ids.filter(id => !wanted.some(s => s.id === id))
		if (missing.length > 0) return refuse(404, `No such story in this project to wait for: ${missing.join(', ')}.`)
	} else {
		const { add } = change
		const name = 'number' in add ? storyName(add.number) : 'That story'
		// Past the column's range there is nothing to find, and asking would throw
		const where = 'number' in add ? { projectId, number: Math.min(add.number, 2 ** 31 - 1) } : { projectId, id: add.id }
		const blocker = await prisma.story.findFirst({ where, select: { id: true, number: true } })
		if (!blocker) return refuse(404, `${name} isn't in this project.`)
		wanted = current.some(b => b.id === blocker.id) ? current : [...current, blocker]
	}

	if (wanted.some(s => s.id === story.id)) return refuse(400, `${storyName(story.number)} can't wait for itself.`)
	const add = wanted.filter(s => !current.some(b => b.id === s.id))
	if (add.length > 0 && wanted.length > MAX_BLOCKERS) return refuse(400, TOO_MANY)
	const loop = add.length === 0 ? null : await loopRefusal(prisma, projectId, story, add)
	return loop ?? { ok: true, add, remove: current.filter(b => !wanted.some(s => s.id === b.id)) }
}

const blockerAdded = (number: number) =>
	({ field: 'blocker', oldValue: null, newValue: storyName(number) }) as const satisfies StoryChange
export const blockerRemoved = (number: number) =>
	({ field: 'blocker', oldValue: storyName(number), newValue: null }) as const satisfies StoryChange

/** Writes a plan; the changes it really made, or a refusal when someone else's change meanwhile makes it a loop or one too many. */
export async function applyBlockers(
	prisma: PrismaClient,
	projectId: string,
	storyId: string,
	plan: BlockerPlan,
): Promise<{ ok: true; changes: StoryChange[] } | BlockerRefusal> {
	const added: StoryName[] = []
	// Rows an older version left behind when it moved the story would stand in the way of the same pair
	if (plan.add.length > 0) await prisma.storyBlocker.deleteMany({ where: { storyId, projectId: { not: projectId } } })
	for (const blocker of plan.add) {
		try {
			await prisma.storyBlocker.create({ data: { storyId, blockerId: blocker.id, projectId } })
			added.push(blocker)
		} catch (error) {
			if (!(error instanceof Prisma.PrismaClientKnownRequestError)) throw error
			// P2002: the same add sent twice, and the other one saved it. P2003: one of the two was deleted meanwhile
			if (error.code !== 'P2002' && error.code !== 'P2003') throw error
		}
	}
	const story =
		added.length === 0 ? null : await prisma.story.findFirst({ where: { id: storyId }, select: { id: true, number: true } })
	// D1 has no transactions, so two adds that make a loop or pass the limit together are only seen once both are in
	const refusal = story
		? ((await limitRefusal(prisma, storyId, plan)) ?? (await loopRefusal(prisma, projectId, story, added)))
		: null
	if (refusal) {
		await prisma.storyBlocker.deleteMany({ where: { storyId, blockerId: { in: added.map(b => b.id) } } })
		return refusal
	}
	const changes: StoryChange[] = added.map(b => blockerAdded(b.number))
	for (const blocker of plan.remove) {
		const { count } = await prisma.storyBlocker.deleteMany({ where: { storyId, blockerId: blocker.id } })
		if (count > 0) changes.push(blockerRemoved(blocker.number))
	}
	return { ok: true, changes }
}

/** The stories waiting for any of these: their cards show its title and state, and lose it when it goes. */
export async function storiesWaitingFor(
	prisma: PrismaClient,
	projectId: string,
	blockerIds: readonly string[],
): Promise<string[]> {
	const rows = await readChunks(blockerIds, chunk =>
		// By id alone: with the project here too, SQLite may read all the project's blockers instead
		prisma.storyBlocker.findMany({ where: { blockerId: { in: chunk } }, select: { storyId: true, projectId: true } }),
	)
	return [...new Set(rows.flatMap(row => (row.projectId === projectId ? [row.storyId] : [])))]
}
