import { Prisma, type PrismaClient } from '@prisma/client'
import { projectChanged } from '~/live/notify.server'
import { listMembers, normaliseEmail, type MemberRow } from './members.server'
import { canOwnStories, MAX_OWNERS } from './owners'
import { recordStoryEvents, type Actor, type StoryChange } from './story-events.server'

export const OWNERS_INCLUDE = {
	orderBy: { createdAt: 'asc' },
	// createdAt too: past ~98 stories Prisma splits the query and sorts in memory, and its engine panics without the field
	select: { createdAt: true, user: { select: { id: true, email: true } } },
} as const

/** Starting a story nobody owns makes whoever started it the owner, as in Pivotal. */
export async function ownIfUnowned(prisma: PrismaClient, actor: Actor, projectId: string, storyId: string): Promise<boolean> {
	if (actor.userId === null) return false
	const [owners, user] = await Promise.all([
		prisma.storyOwner.count({ where: { storyId } }),
		prisma.user.findUnique({ where: { id: actor.userId }, select: { email: true } }),
	])
	if (owners > 0 || !user) return false
	try {
		await prisma.storyOwner.create({ data: { storyId, userId: actor.userId } })
	} catch (error) {
		// A double start by the same person: the first one already made them owner
		if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') return false
		throw error
	}
	await recordStoryEvents(prisma, actor, projectId, storyId, [{ field: 'owner', oldValue: null, newValue: user.email }])
	return true
}

/** One change per owner added (null → email) or removed (email → null). */
export function ownerChanges(before: string[], after: string[]): StoryChange[] {
	const had = new Set(before)
	const has = new Set(after)
	return [
		...after.filter(email => !had.has(email)).map(email => ({ field: 'owner' as const, oldValue: null, newValue: email })),
		...before.filter(email => !has.has(email)).map(email => ({ field: 'owner' as const, oldValue: email, newValue: null })),
	]
}

/** Replaces the story's owners; the caller has checked each one may own stories here. */
export async function replaceOwners(
	prisma: PrismaClient,
	projectId: string,
	storyId: string,
	owners: ReadonlyArray<{ userId: string; email: string }>,
): Promise<StoryChange[]> {
	const current = await prisma.storyOwner.findMany({ where: { storyId }, ...OWNERS_INCLUDE })
	const before = current.map(o => o.user)
	const wanted = new Set(owners.map(o => o.userId))
	const removed = before.filter(u => !wanted.has(u.id)).map(u => u.id)
	const had = new Set(before.map(u => u.id))
	const added = owners.filter(o => !had.has(o.userId))
	if (removed.length > 0) await prisma.storyOwner.deleteMany({ where: { storyId, userId: { in: removed } } })
	const now = Date.now()
	for (const [i, owner] of added.entries()) {
		// upsert, so a quick double submit can't fail on the primary key; a millisecond apart keeps the order given
		await prisma.storyOwner.upsert({
			where: { storyId_userId: { storyId, userId: owner.userId } },
			create: { storyId, userId: owner.userId, createdAt: new Date(now + i) },
			update: {},
		})
	}
	const addedIds = added.map(o => o.userId)
	const kept = await keepWithinLimit(prisma, projectId, storyId, addedIds)
	return ownerChanges(
		before.map(u => u.email),
		owners.filter(o => had.has(o.userId) || kept.has(o.userId)).map(o => o.email),
	)
}

const FULL_CHECKS = 5

/** D1 has no transactions, so owners just added only stand once the story is seen within the limit; returns who stayed. */
async function keepWithinLimit(
	prisma: PrismaClient,
	projectId: string,
	storyId: string,
	added: readonly string[],
): Promise<ReadonlySet<string>> {
	let mine = [...added]
	const backOut = async (userIds: string[]) => {
		await prisma.storyOwner.deleteMany({ where: { storyId, userId: { in: userIds } } })
		mine = mine.filter(id => !userIds.includes(id))
		// A board may have loaded while they were there
		projectChanged(prisma, projectId)
	}
	for (let check = 0; check < FULL_CHECKS && mine.length > 0; check++) {
		const now = await prisma.storyOwner.findMany({
			where: { storyId },
			orderBy: [{ createdAt: 'asc' }, { userId: 'asc' }],
			select: { userId: true },
		})
		if (now.length <= MAX_OWNERS) return new Set(mine)
		// Mine past the limit go; if none are, look again once the others have backed out
		const past = now.slice(MAX_OWNERS).flatMap(o => (mine.includes(o.userId) ? [o.userId] : []))
		if (past.length > 0) await backOut(past)
	}
	if (mine.length > 0) await backOut(mine)
	return new Set()
}

const TOO_MANY_OWNERS = `A story can have at most ${MAX_OWNERS} owners.`
const cannotOwn = (who: string, able: ReadonlyArray<{ email: string }>) =>
	`${who} can't own stories in this project. Story owners must be one of: ${able.map(m => m.email).join(', ')}.`

export type OwnerAdd = { ok: true; changes: StoryChange[] } | { ok: false; error: string }

/** Adds one person to whoever owns the story now; the caller has checked the story is in the project. */
export async function addOwner(prisma: PrismaClient, projectId: string, storyId: string, userId: string): Promise<OwnerAdd> {
	const [members, current] = await Promise.all([
		listMembers(prisma, projectId),
		prisma.storyOwner.findMany({ where: { storyId }, select: { userId: true } }),
	])
	if (current.some(o => o.userId === userId)) return { ok: true, changes: [] }
	const able = members.filter(m => canOwnStories(m.role))
	const person = able.find(m => m.userId === userId)
	if (!person) return { ok: false, error: cannotOwn('That person', able) }
	if (current.length >= MAX_OWNERS) return { ok: false, error: TOO_MANY_OWNERS }
	try {
		await prisma.storyOwner.create({ data: { storyId, userId } })
	} catch (error) {
		// The same add sent twice: the other one saved it
		if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') return { ok: true, changes: [] }
		throw error
	}
	const kept = await keepWithinLimit(prisma, projectId, storyId, [userId])
	return kept.has(userId) ? { ok: true, changes: ownerChanges([], [person.email]) } : { ok: false, error: TOO_MANY_OWNERS }
}

/** Takes one person off the story and leaves the rest; no change when they don't own it. */
export async function removeOwner(prisma: PrismaClient, storyId: string, userId: string): Promise<StoryChange[]> {
	const owner = await prisma.storyOwner.findUnique({
		where: { storyId_userId: { storyId, userId } },
		select: { user: { select: { email: true } } },
	})
	if (!owner) return []
	// Of two removes at once, only the one that deleted the row records it
	const { count } = await prisma.storyOwner.deleteMany({ where: { storyId, userId } })
	return count === 0 ? [] : ownerChanges([owner.user.email], [])
}

type OwnerRef = { userId: string; email: string }
export type OwnerLookup = { ok: true; owners: OwnerRef[] } | { ok: false; error: string }

/** Owners by email or "me"; each must be an owner or member of the project, or own this story already. */
export async function resolveOwners(
	prisma: PrismaClient,
	projectId: string,
	storyId: string | null,
	refs: { emails: string[]; me: string },
): Promise<OwnerLookup> {
	const [members, current] = await Promise.all([
		listMembers(prisma, projectId),
		storyId === null ? [] : prisma.storyOwner.findMany({ where: { storyId, story: { projectId } }, ...OWNERS_INCLUDE }),
	])
	const able: OwnerRef[] = members.filter(m => canOwnStories(m.role))
	// Someone who left or became a viewer keeps what they own until they are taken off it
	const allowed = [...able, ...current.map(o => ({ userId: o.user.id, email: o.user.email }))]
	const matches = (key: string) => (person: OwnerRef) => {
		if (key.trim().toLowerCase() === 'me') return person.userId === refs.me
		return normaliseEmail(person.email) === normaliseEmail(key)
	}
	const found: OwnerRef[] = []
	const unknown: string[] = []
	for (const key of refs.emails) {
		const person = allowed.find(matches(key))
		if (!person) unknown.push(key)
		else if (!found.some(f => f.userId === person.userId)) found.push(person)
	}
	if (unknown.length > 0) return { ok: false, error: cannotOwn(unknown.join(', '), able) }
	if (found.length > MAX_OWNERS) return { ok: false, error: TOO_MANY_OWNERS }
	return { ok: true, owners: found }
}

/** Anyone on the project, viewers included: a requester asks for work they may not do. */
export async function resolveMember(
	prisma: PrismaClient,
	projectId: string,
	ref: { userId: string } | { email: string; me: string },
): Promise<{ ok: true; member: MemberRow } | { ok: false; error: string }> {
	const members = await listMembers(prisma, projectId)
	const member =
		'userId' in ref
			? members.find(m => m.userId === ref.userId)
			: ref.email.trim().toLowerCase() === 'me'
				? members.find(m => m.userId === ref.me)
				: members.find(m => normaliseEmail(m.email) === normaliseEmail(ref.email))
	if (!member) {
		const label = 'userId' in ref ? 'That person' : ref.email
		return { ok: false, error: `${label} is not on this project.` }
	}
	return { ok: true, member }
}
