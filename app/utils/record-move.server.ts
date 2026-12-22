import type { PrismaClient } from '@prisma/client'
import type { Actor } from './story-events.server'
import { MOVE_FOLD_MS, neighbourOf, readMoveStart, storedMove, storedStart, type MoveNeighbour } from './story-moves'
import { moveDirection } from './story-position'

interface Placed {
	id: string
	number: number
	position: number
}

/** A story's move within its list, as the board stood when it was saved. */
export interface StoryMove {
	storyId: string
	start: { above: Placed | undefined; below: Placed | undefined; at: number }
	/** The rest of its group in order, and its index among them now */
	others: readonly Placed[]
	slot: number
}

/** Runs after the move is saved; a failure is logged, never thrown, so the move itself still succeeds. */
export async function recordMove(prisma: PrismaClient, actor: Actor, projectId: string, move: StoryMove): Promise<void> {
	try {
		await saveMove(prisma, actor, projectId, move)
	} catch (error) {
		console.error(`recordMove failed (storyId=${move.storyId}):`, error)
	}
}

async function saveMove(
	prisma: PrismaClient,
	actor: Actor,
	projectId: string,
	{ storyId, start, others, slot }: StoryMove,
): Promise<void> {
	const end = { above: slot > 0 ? others.at(slot - 1) : undefined, below: others.at(slot) }
	const [latest, titled] = await Promise.all([
		prisma.storyEvent.findFirst({
			where: { storyId },
			orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
			select: { id: true, field: true, oldValue: true, newValue: true, actorUserId: true, actorKeyId: true, createdAt: true },
		}),
		prisma.story.findMany({
			where: { id: { in: [start.above, start.below, end.above, end.below].flatMap(s => s?.id ?? []) } },
			select: { id: true, number: true, title: true },
		}),
	])
	const neighbour = (story: Placed | undefined): MoveNeighbour => {
		const found = titled.find(t => t.id === story?.id)
		return found ? neighbourOf(found) : null
	}
	const to = { above: neighbour(end.above), below: neighbour(end.below) }
	const idsOf = (n: MoveNeighbour) => others.flatMap(s => (s.number === n?.number ? [s.id] : []))

	const sameRun =
		latest?.field === 'position' &&
		latest.actorUserId === actor.userId &&
		latest.actorKeyId === actor.keyId &&
		Date.now() - latest.createdAt.getTime() < MOVE_FOLD_MS
	const from = sameRun ? readMoveStart(latest.oldValue) : null
	if (latest && from) {
		const direction = moveDirection(others, slot, { above: idsOf(from.above), below: idsOf(from.below), at: from.at })
		// Only over the row as it was read: another move folded into it meanwhile keeps its own, and this one gets a new row
		const where = { id: latest.id, newValue: latest.newValue }
		const { count } =
			direction === null
				? await prisma.storyEvent.deleteMany({ where })
				: await prisma.storyEvent.updateMany({ where, data: { newValue: storedMove({ move: direction, ...to }) } })
		if (count > 0) return
	}

	const ids = (story: Placed | undefined) => (story ? [story.id] : [])
	const direction = moveDirection(others, slot, { above: ids(start.above), below: ids(start.below), at: start.at })
	if (direction === null) return
	await prisma.storyEvent.create({
		data: {
			storyId,
			projectId,
			actorUserId: actor.userId,
			actorKeyId: actor.keyId,
			actorLabel: actor.label,
			field: 'position',
			oldValue: storedStart({ above: neighbour(start.above), below: neighbour(start.below), at: start.at }),
			newValue: storedMove({ move: direction, ...to }),
		},
		select: { id: true },
	})
}
