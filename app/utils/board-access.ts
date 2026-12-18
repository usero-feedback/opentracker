import { formDataToJson } from './deserialise'

export const MEMBER_ROLES = ['owner', 'member', 'viewer'] as const
export type MemberRole = (typeof MEMBER_ROLES)[number]

/** A member's role, or public: anyone else on a public board, who reads without seeing names. */
export type BoardAccess = MemberRole | 'public'

export function isMemberRole(value: unknown): value is MemberRole {
	return typeof value === 'string' && (MEMBER_ROLES as readonly string[]).includes(value)
}

/** Select for a project's `members` relation that finds just this user's row; signed out matches nothing. */
export function membershipOf(userId: string | null) {
	return { where: { userId: userId ?? '' }, select: { role: true }, take: 1 } as const
}

/** Membership decides; anyone may view a public board; otherwise null, which callers treat as not found. */
export function boardAccess(project: { isPublic: boolean; members: ReadonlyArray<{ role: string }> } | null): BoardAccess | null {
	if (!project) return null
	const role = project.members[0]?.role
	if (isMemberRole(role)) return role
	return project.isPublic ? 'public' : null
}

/** Stories, labels, comments, velocity, import and export. */
export function canEdit(access: BoardAccess | null): boolean {
	return access === 'owner' || access === 'member'
}

/** Members, invites, sharing, rename. */
export function canManage(access: BoardAccess | null): boolean {
	return access === 'owner'
}

/** Read-only intents anyone who can see the board may run. */
export const READ_INTENTS: ReadonlySet<string> = new Set(['getComments'])

/** Whether a submitted form only reads, so it neither reloads the board nor counts as a save. */
export function isReadSubmission(formData: FormData | undefined): boolean {
	if (!formData?.has('json')) return false
	try {
		const intent = formDataToJson(formData).type
		return typeof intent === 'string' && READ_INTENTS.has(intent)
	} catch {
		return false
	}
}

/** Board intents only an owner may run. */
export const OWNER_INTENTS: ReadonlySet<string> = new Set(['setPublic'])

export function canRunIntent(access: BoardAccess | null, intent: string): boolean {
	if (access === null) return false
	if (READ_INTENTS.has(intent)) return true
	if (OWNER_INTENTS.has(intent)) return canManage(access)
	return canEdit(access)
}

/** Members and invited viewers see who wrote what; the public sees no names. */
export function seesNames(access: BoardAccess): boolean {
	return access !== 'public'
}

/** "will" for will@example.com; the app has no names, so the local part stands in. */
export function displayName(email: string): string {
	const at = email.indexOf('@')
	return at > 0 ? email.slice(0, at) : email
}
