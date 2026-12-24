import { Prisma, type PrismaClient } from '@prisma/client'
import { projectChanged } from '~/live/notify.server'
import { canWorkIn, currentOwner, takeOffStory } from './former-owners.server'
import { listMembers, normaliseEmail, type MemberRow } from './members.server'
import { canOwnStories, MAX_OWNERS } from './owners'
import { recordStoryEvents, type Actor, type StoryChange } from './story-events.server'

export const OWNERS_INCLUDE = {
	orderBy: { createdAt: 'asc' },
	// createdAt too: past ~98 stories Prisma splits the query and sorts in memory, and its engine panics without the field
	select: { createdAt: true, user: { select: { id: true, email: true } } },
} as const

/** Starting a story nobody on the project owns makes whoever started it the owner, as in Pivotal, in place of people who left. */
export async function ownIfUnowned(
	prisma: PrismaClient,
	actor: Actor,
	projectId: string,
	storyId: string,
	/** When it was started, by which an undo knows this owner from one added by hand */
	startedAt = new Date(),
): Promise<boolean> {
	if (actor.userId === null) return false
	const [current, former, user] = await Promise.all([
		prisma.storyOwner.count({ where: { storyId, ...currentOwner(projectId) } }),
		prisma.storyOwner.findMany({ where: { storyId, NOT: currentOwner(projectId) }, ...OWNERS_INCLUDE }),
		prisma.user.findUnique({ where: { id: actor.userId }, select: { email: true } }),
	])
	if (current > 0 || !user) return false
	const left = await takeOff(
		prisma,
		storyId,
		former.map(o => o.user),
	)
	await recordStoryEvents(prisma, actor, projectId, storyId, left)
	try {
		await prisma.storyOwner.create({ data: { storyId, userId: actor.userId, createdAt: startedAt } })
	} catch (error) {
		// A double start by the same person: the first one already made them owner
		if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') return false
		throw error
	}
	await recordStoryEvents(prisma, actor, projectId, storyId, [{ field: 'owner', oldValue: null, newValue: user.email }])
	return true
}

const ownerAdded = (email: string): StoryChange => ({ field: 'owner', oldValue: null, newValue: email })

/** Takes these people off the story; one change (email → null) for each this call took off, not someone else's at the same moment. */
async function takeOff(
	prisma: PrismaClient,
	storyId: string,
	people: ReadonlyArray<{ id: string; email: string }>,
): Promise<StoryChange[]> {
	const changes: StoryChange[] = []
	for (const { id, email } of people) {
		if (await takeOffStory(prisma, storyId, id)) changes.push({ field: 'owner', oldValue: email, newValue: null })
	}
	return changes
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
	const had = new Set(before.map(u => u.id))
	const added = owners.filter(o => !had.has(o.userId))
	const removals = await takeOff(
		prisma,
		storyId,
		before.filter(u => !wanted.has(u.id)),
	)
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
	const kept = await keepAllowed(prisma, projectId, storyId, addedIds)
	return [...added.filter(o => kept.has(o.userId)).map(o => ownerAdded(o.email)), ...removals]
}

const FULL_CHECKS = 5

/** D1 has no transactions, so owners just added only stand once they are seen on the project and within the limit; returns who stayed. */
async function keepAllowed(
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
	if (mine.length === 0) return new Set()
	// Someone removed since the caller checked: their stories may have been cleared before this one was added
	const working = await prisma.projectMember.findMany({
		where: { ...canWorkIn(projectId), userId: { in: mine } },
		select: { userId: true },
	})
	const gone = mine.filter(id => !working.some(m => m.userId === id))
	if (gone.length > 0) await backOut(gone)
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
	const kept = await keepAllowed(prisma, projectId, storyId, [userId])
	if (kept.has(userId)) return { ok: true, changes: [ownerAdded(person.email)] }
	const stillHere = await prisma.projectMember.count({ where: { ...canWorkIn(projectId), userId } })
	if (stillHere > 0) return { ok: false, error: TOO_MANY_OWNERS }
	const others = able.filter(m => m.userId !== userId)
	return { ok: false, error: cannotOwn('That person', others) }
}

/** Takes one person off the story and leaves the rest; no change when they don't own it. */
export async function removeOwner(prisma: PrismaClient, storyId: string, userId: string): Promise<StoryChange[]> {
	const owner = await prisma.storyOwner.findUnique({
		where: { storyId_userId: { storyId, userId } },
		select: { user: { select: { id: true, email: true } } },
	})
	return owner ? takeOff(prisma, storyId, [owner.user]) : []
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
