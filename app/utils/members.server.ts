import { Prisma, type PrismaClient } from '@prisma/client'
import { projectChanged } from '~/live/notify.server'
import { isMemberRole, type MemberRole } from './board-access'
import { dropFormerOwner } from './former-owners.server'
import { canOwnStories, initialsOf } from './owners'
import { displayName, nameWithEmail, PERSON_SELECT, type Person } from './person-name'
import type { Actor } from './story-events.server'

export const INVITE_TTL_DAYS = 14
const DAY_MS = 24 * 60 * 60 * 1000

/** Nested create for a new project: its creator is its first owner. */
export function ownerMembership(userId: string) {
	return { create: { userId, role: 'owner' } }
}

export function normaliseEmail(email: string): string {
	return email.trim().toLowerCase()
}

export function base64Url(bytes: ArrayBuffer): string {
	return btoa(String.fromCharCode(...new Uint8Array(bytes)))
		.replace(/\+/g, '-')
		.replace(/\//g, '_')
		.replace(/=+$/, '')
}

/** Derived from the invite id and the session secret, so the owner can copy a pending link again while the database holds only a hash. */
export async function inviteToken(secret: string, inviteId: string): Promise<string> {
	const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, [
		'sign',
	])
	return base64Url(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(`project-invite:${inviteId}`)))
}

export async function hashInviteToken(token: string): Promise<string> {
	const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token))
	return Array.from(new Uint8Array(digest))
		.map(b => b.toString(16).padStart(2, '0'))
		.join('')
}

export function invitePath(token: string): string {
	return `/invite/${token}`
}

export interface MemberRow {
	userId: string
	email: string
	/** Display name */
	name: string
	initials: string
	role: MemberRole
}

export interface PendingInvite {
	id: string
	email: string
	role: MemberRole
	expiresAt: Date
}

export async function listMembers(prisma: PrismaClient, projectId: string): Promise<MemberRow[]> {
	const rows = await prisma.projectMember.findMany({
		where: { projectId },
		select: { userId: true, role: true, user: { select: PERSON_SELECT } },
		orderBy: { createdAt: 'asc' },
	})
	return rows.flatMap(({ userId, role, user }) =>
		isMemberRole(role) ? [{ userId, email: user.email, name: displayName(user), initials: initialsOf(user), role }] : [],
	)
}

/** Open invites, expired ones included so the owner can see and resend them. */
export async function listPendingInvites(prisma: PrismaClient, projectId: string): Promise<PendingInvite[]> {
	const rows = await prisma.projectInvite.findMany({
		where: { projectId, acceptedAt: null },
		select: { id: true, email: true, role: true, expiresAt: true },
		orderBy: { createdAt: 'desc' },
	})
	return rows.flatMap(r => (isMemberRole(r.role) ? [{ ...r, role: r.role }] : []))
}

export type CreateInviteResult = { ok: true; invite: PendingInvite; token: string } | { ok: false; error: string }

interface InviteInput {
	projectId: string
	email: string
	role: MemberRole
	invitedBy: { id: string; sessionVersion: number }
	secret: string
}

/** Invites an address, unless the inviter's session ended while this ran. */
export async function createInvite(prisma: PrismaClient, input: InviteInput, now = new Date()): Promise<CreateInviteResult> {
	const stored = await storeInvite(prisma, input, now)
	if (!stored.ok) return stored
	// A reset raises the version before it deletes invites, so one of the two always removes an invite made during it
	const { id, sessionVersion } = input.invitedBy
	const inviter = await prisma.user.findUnique({ where: { id }, select: { sessionVersion: true } })
	if (inviter?.sessionVersion === sessionVersion) return stored
	await prisma.projectInvite.deleteMany({ where: { id: stored.invite.id, invitedByUserId: id, acceptedAt: null } })
	return { ok: false, error: 'Your session ended. Log in and try again.' }
}

/** One open invite per address: inviting again keeps its link and refreshes its role and expiry. */
async function storeInvite(prisma: PrismaClient, input: InviteInput, now: Date): Promise<CreateInviteResult> {
	const email = normaliseEmail(input.email)
	const members = await listMembers(prisma, input.projectId)
	if (members.some(m => normaliseEmail(m.email) === email)) {
		return { ok: false, error: `${email} is already on this project.` }
	}
	const expiresAt = new Date(now.getTime() + INVITE_TTL_DAYS * DAY_MS)
	const refresh = { role: input.role, expiresAt, invitedByUserId: input.invitedBy.id }
	const key = { projectId_email: { projectId: input.projectId, email } }
	const existing = await prisma.projectInvite.findUnique({ where: key, select: { id: true, acceptedAt: true } })
	// An open invite keeps its id, so the link already sent keeps working; a used one (they left since) starts over
	if (existing?.acceptedAt) await prisma.projectInvite.deleteMany({ where: { id: existing.id } })
	if (existing && !existing.acceptedAt) {
		await prisma.projectInvite.update({ where: { id: existing.id }, data: refresh })
		return { ok: true, invite: { id: existing.id, email, ...refresh }, token: await inviteToken(input.secret, existing.id) }
	}
	const id = crypto.randomUUID()
	const token = await inviteToken(input.secret, id)
	try {
		await prisma.projectInvite.create({
			data: { id, projectId: input.projectId, email, tokenHash: await hashInviteToken(token), createdAt: now, ...refresh },
		})
	} catch (error) {
		// Two quick invites to one address: the other request created it first, so this one is the same invite
		if (!(error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002')) throw error
		const winner = await prisma.projectInvite.findUniqueOrThrow({ where: key, select: { id: true } })
		return { ok: true, invite: { id: winner.id, email, ...refresh }, token: await inviteToken(input.secret, winner.id) }
	}
	return { ok: true, invite: { id, email, ...refresh }, token }
}

export const INVITE_EMAIL_LIMITS = { perTenMinutes: 10, perDay: 50 } as const
const MINUTE_MS = 60 * 1000
// A brand new account sends no invite emails; its links still work
const NEW_ACCOUNT_MS = 10 * MINUTE_MS

/** send: the slot is taken and the email may go. Otherwise why not: a new account, over the limits, or this address just got one. */
export type InviteEmailVerdict = 'send' | 'newAccount' | 'limited' | 'recent'

/** Checks the sender's limits and, when it may send, logs the email first so a burst of requests counts every one. */
export async function claimInviteEmail(
	prisma: PrismaClient,
	senderId: string,
	to: string,
	now = new Date(),
): Promise<InviteEmailVerdict> {
	const email = normaliseEmail(to)
	const ago = (ms: number) => new Date(now.getTime() - ms)
	const [sender, recentToAddress] = await Promise.all([
		prisma.user.findUniqueOrThrow({ where: { id: senderId }, select: { createdAt: true } }),
		prisma.inviteEmail.count({ where: { email, createdAt: { gt: ago(MINUTE_MS) } } }),
	])
	if (sender.createdAt > ago(NEW_ACCOUNT_MS)) return 'newAccount'
	if (recentToAddress > 0) return 'recent'
	const logged = await prisma.inviteEmail.create({ data: { userId: senderId, email, createdAt: now }, select: { id: true } })
	// Only emails logged before this one count, so of a burst sent at once the first ones go out
	const upToMine = (since: Date): Prisma.InviteEmailWhereInput => ({
		userId: senderId,
		OR: [{ createdAt: { gt: since, lt: now } }, { createdAt: now, id: { lte: logged.id } }],
	})
	const [lastTen, lastDay] = await Promise.all([
		prisma.inviteEmail.count({ where: upToMine(ago(10 * MINUTE_MS)) }),
		prisma.inviteEmail.count({ where: upToMine(ago(24 * 60 * MINUTE_MS)) }),
	])
	if (lastTen <= INVITE_EMAIL_LIMITS.perTenMinutes && lastDay <= INVITE_EMAIL_LIMITS.perDay) return 'send'
	await prisma.inviteEmail.delete({ where: { id: logged.id } })
	return 'limited'
}

export async function revokeInvite(prisma: PrismaClient, projectId: string, inviteId: string): Promise<boolean> {
	const { count } = await prisma.projectInvite.deleteMany({ where: { id: inviteId, projectId, acceptedAt: null } })
	return count > 0
}

/** Who an invite is from. A chosen name comes with its email: someone outside the project has nothing else to check it by. */
export function inviterName(person: Person): string {
	return nameWithEmail(displayName(person), person.email)
}

export interface InviteDetails {
	id: string
	projectId: string
	projectName: string
	email: string
	role: MemberRole
	inviterName: string
	expiresAt: Date
	acceptedAt: Date | null
}

export async function findInvite(prisma: PrismaClient, token: string): Promise<InviteDetails | null> {
	const invite = await prisma.projectInvite.findUnique({
		where: { tokenHash: await hashInviteToken(token) },
		select: {
			id: true,
			projectId: true,
			email: true,
			role: true,
			expiresAt: true,
			acceptedAt: true,
			project: { select: { name: true } },
			invitedBy: { select: PERSON_SELECT },
		},
	})
	if (!invite || !isMemberRole(invite.role)) return null
	return {
		id: invite.id,
		projectId: invite.projectId,
		projectName: invite.project.name,
		email: invite.email,
		role: invite.role,
		inviterName: inviterName(invite.invitedBy),
		expiresAt: invite.expiresAt,
		acceptedAt: invite.acceptedAt,
	}
}

const INVITE_PATH = /^\/invite\/([A-Za-z0-9_-]+)$/

/** Who invited you to what, when login or signup will return to an open invite; null otherwise. */
export async function inviteForRedirect(
	prisma: PrismaClient,
	redirectTo: string | null,
	now = new Date(),
): Promise<{ inviterName: string; projectName: string; email: string } | null> {
	const token = INVITE_PATH.exec(redirectTo ?? '')?.[1]
	if (!token) return null
	const invite = await findInvite(prisma, token)
	if (!invite || invite.acceptedAt || invite.expiresAt <= now) return null
	return { inviterName: invite.inviterName, projectName: invite.projectName, email: normaliseEmail(invite.email) }
}

export type InviteStatus =
	| { status: 'open'; invite: InviteDetails }
	| { status: 'alreadyMember'; projectId: string }
	| { status: 'notFound' }
	| { status: 'used'; invite: InviteDetails }
	| { status: 'expired'; invite: InviteDetails }
	| { status: 'wrongEmail'; invite: InviteDetails }

export type AcceptResult =
	| Exclude<InviteStatus, { status: 'open' }>
	| { status: 'joined'; projectId: string; projectName: string }

/** What the signed-in user would get from this link, without changing anything. */
export async function inviteStatus(
	prisma: PrismaClient,
	token: string,
	user: { id: string; email: string },
	now = new Date(),
): Promise<InviteStatus> {
	const invite = await findInvite(prisma, token)
	if (!invite) return { status: 'notFound' }
	const existing = await prisma.projectMember.findUnique({
		where: { projectId_userId: { projectId: invite.projectId, userId: user.id } },
		select: { role: true },
	})
	if (existing) return { status: 'alreadyMember', projectId: invite.projectId }
	if (invite.acceptedAt) return { status: 'used', invite }
	if (invite.expiresAt <= now) return { status: 'expired', invite }
	if (normaliseEmail(user.email) !== invite.email) return { status: 'wrongEmail', invite }
	return { status: 'open', invite }
}

/** Joins the signed-in user if the invite is open, unexpired and addressed to their email (any case). */
export async function acceptInvite(
	prisma: PrismaClient,
	token: string,
	user: { id: string; email: string },
	now = new Date(),
): Promise<AcceptResult> {
	const status = await inviteStatus(prisma, token, user, now)
	if (status.status !== 'open') return status
	const { invite } = status

	// Claim first, so two tabs racing on one link join once
	const claimed = await prisma.projectInvite.updateMany({ where: { id: invite.id, acceptedAt: null }, data: { acceptedAt: now } })
	if (claimed.count === 0) return { status: 'used', invite }
	projectChanged(prisma, invite.projectId, 'everything')
	await prisma.projectMember.upsert({
		where: { projectId_userId: { projectId: invite.projectId, userId: user.id } },
		create: { projectId: invite.projectId, userId: user.id, role: invite.role },
		update: {},
	})
	return { status: 'joined', projectId: invite.projectId, projectName: invite.projectName }
}

export type MemberChange = { ok: true } | { ok: false; error: string }

const LAST_OWNER = 'A project needs at least one owner. Make someone else an owner first.'
const GONE = 'They are no longer on this project.'

/** This member's row, written only if it isn't an owner's or another owner remains, checked inside the one statement. */
function keepsAnOwner(projectId: string, userId: string, role: string): Prisma.ProjectMemberWhereInput {
	const row = { projectId, userId, role }
	return role === 'owner' ? { ...row, project: { members: { some: { role: 'owner', userId: { not: userId } } } } } : row
}

/** A change to viewer also takes them off the project's unaccepted stories, recorded as the actor's. */
export async function changeRole(
	prisma: PrismaClient,
	projectId: string,
	userId: string,
	role: MemberRole,
	actor: Actor,
): Promise<MemberChange> {
	const member = await prisma.projectMember.findUnique({
		where: { projectId_userId: { projectId, userId } },
		select: { role: true },
	})
	if (!member) return { ok: false, error: GONE }
	if (member.role === role) return { ok: true }
	const where = role === 'owner' ? { projectId, userId } : keepsAnOwner(projectId, userId, member.role)
	const { count } = await prisma.projectMember.updateMany({ where, data: { role } })
	if (count === 0) return { ok: false, error: member.role === 'owner' ? LAST_OWNER : GONE }
	if (!canOwnStories(role)) await dropFormerOwner(prisma, projectId, userId, actor)
	return { ok: true }
}

/** Takes someone off the project, and off its unaccepted stories; the actor is whoever removed them, or themselves when they leave. */
export async function removeMember(prisma: PrismaClient, projectId: string, userId: string, actor: Actor): Promise<MemberChange> {
	const member = await prisma.projectMember.findUnique({
		where: { projectId_userId: { projectId, userId } },
		select: { role: true },
	})
	if (!member) return { ok: true }
	const { count } = await prisma.projectMember.deleteMany({ where: keepsAnOwner(projectId, userId, member.role) })
	if (count === 0) return member.role === 'owner' ? { ok: false, error: LAST_OWNER } : { ok: true }
	await dropFormerOwner(prisma, projectId, userId, actor)
	return { ok: true }
}
