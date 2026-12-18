import type { PrismaClient } from '@prisma/client'
import { displayName, isMemberRole, type MemberRole } from './board-access'

export const INVITE_TTL_DAYS = 14
const DAY_MS = 24 * 60 * 60 * 1000

/** Nested create for a new project: its creator is its first owner. */
export function ownerMembership(userId: string) {
	return { create: { userId, role: 'owner' } }
}

export function normaliseEmail(email: string): string {
	return email.trim().toLowerCase()
}

function base64Url(bytes: ArrayBuffer): string {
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
	name: string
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
		select: { userId: true, role: true, user: { select: { email: true } } },
		orderBy: { createdAt: 'asc' },
	})
	return rows.flatMap(r =>
		isMemberRole(r.role) ? [{ userId: r.userId, email: r.user.email, name: displayName(r.user.email), role: r.role }] : [],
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

/** One open invite per address: inviting again replaces the old one, so its link stops working. */
export async function createInvite(
	prisma: PrismaClient,
	input: { projectId: string; email: string; role: MemberRole; invitedByUserId: string; secret: string },
	now = new Date(),
): Promise<CreateInviteResult> {
	const email = normaliseEmail(input.email)
	const members = await listMembers(prisma, input.projectId)
	if (members.some(m => normaliseEmail(m.email) === email)) {
		return { ok: false, error: `${email} is already on this project.` }
	}
	const id = crypto.randomUUID()
	const token = await inviteToken(input.secret, id)
	const expiresAt = new Date(now.getTime() + INVITE_TTL_DAYS * DAY_MS)
	await prisma.projectInvite.deleteMany({ where: { projectId: input.projectId, email } })
	await prisma.projectInvite.create({
		data: {
			id,
			projectId: input.projectId,
			email,
			role: input.role,
			tokenHash: await hashInviteToken(token),
			invitedByUserId: input.invitedByUserId,
			expiresAt,
			createdAt: now,
		},
	})
	return { ok: true, invite: { id, email, role: input.role, expiresAt }, token }
}

export async function revokeInvite(prisma: PrismaClient, projectId: string, inviteId: string): Promise<boolean> {
	const { count } = await prisma.projectInvite.deleteMany({ where: { id: inviteId, projectId, acceptedAt: null } })
	return count > 0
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
			invitedBy: { select: { email: true } },
		},
	})
	if (!invite || !isMemberRole(invite.role)) return null
	return {
		id: invite.id,
		projectId: invite.projectId,
		projectName: invite.project.name,
		email: invite.email,
		role: invite.role,
		inviterName: displayName(invite.invitedBy.email),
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
): Promise<{ inviterName: string; projectName: string } | null> {
	const token = INVITE_PATH.exec(redirectTo ?? '')?.[1]
	if (!token) return null
	const invite = await findInvite(prisma, token)
	if (!invite || invite.acceptedAt || invite.expiresAt <= now) return null
	return { inviterName: invite.inviterName, projectName: invite.projectName }
}

export type AcceptResult =
	| { status: 'joined'; projectId: string; projectName: string }
	| { status: 'alreadyMember'; projectId: string }
	| { status: 'notFound' }
	| { status: 'used'; invite: InviteDetails }
	| { status: 'expired'; invite: InviteDetails }
	| { status: 'wrongEmail'; invite: InviteDetails }

/** Joins the signed-in user if the invite is open, unexpired and addressed to their email (any case). */
export async function acceptInvite(
	prisma: PrismaClient,
	token: string,
	user: { id: string; email: string },
	now = new Date(),
): Promise<AcceptResult> {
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

	// Claim first, so two tabs racing on one link join once
	const claimed = await prisma.projectInvite.updateMany({ where: { id: invite.id, acceptedAt: null }, data: { acceptedAt: now } })
	if (claimed.count === 0) return { status: 'used', invite }
	await prisma.projectMember.upsert({
		where: { projectId_userId: { projectId: invite.projectId, userId: user.id } },
		create: { projectId: invite.projectId, userId: user.id, role: invite.role },
		update: {},
	})
	return { status: 'joined', projectId: invite.projectId, projectName: invite.projectName }
}

export type MemberChange = { ok: true } | { ok: false; error: string }

const LAST_OWNER = 'A project needs at least one owner. Make someone else an owner first.'

async function isLastOwner(prisma: PrismaClient, projectId: string, userId: string): Promise<boolean> {
	const owners = await prisma.projectMember.findMany({ where: { projectId, role: 'owner' }, select: { userId: true } })
	return owners.length === 1 && owners[0]?.userId === userId
}

export async function changeRole(
	prisma: PrismaClient,
	projectId: string,
	userId: string,
	role: MemberRole,
): Promise<MemberChange> {
	const member = await prisma.projectMember.findUnique({
		where: { projectId_userId: { projectId, userId } },
		select: { role: true },
	})
	if (!member) return { ok: false, error: 'They are no longer on this project.' }
	if (member.role === role) return { ok: true }
	if (role !== 'owner' && (await isLastOwner(prisma, projectId, userId))) return { ok: false, error: LAST_OWNER }
	await prisma.projectMember.update({ where: { projectId_userId: { projectId, userId } }, data: { role } })
	return { ok: true }
}

export async function removeMember(prisma: PrismaClient, projectId: string, userId: string): Promise<MemberChange> {
	if (await isLastOwner(prisma, projectId, userId)) return { ok: false, error: LAST_OWNER }
	await prisma.projectMember.deleteMany({ where: { projectId, userId } })
	return { ok: true }
}
