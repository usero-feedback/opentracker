import { displayName, seesNames, type BoardAccess, type MemberRole } from './board-access'

/** Pivotal allowed five owners on a story; past that it is a team, not a pair. */
export const MAX_OWNERS = 5

/** Viewers read the board but never do the work, so they can't own a story. */
export function canOwnStories(role: MemberRole): boolean {
	return role === 'owner' || role === 'member'
}

export interface StoryOwner {
	/** null for the public */
	userId: string | null
	/** null for the public */
	email: string | null
	/** null for the public */
	name: string | null
	initials: string
}

/** Someone on the project, as the owner and requester pickers list them; only sent to people who can edit. */
export interface BoardPerson {
	userId: string
	email: string
	name: string
	initials: string
	canOwn: boolean
}

export function boardPerson(member: { userId: string; email: string; role: MemberRole }): BoardPerson {
	return {
		userId: member.userId,
		email: member.email,
		name: displayName(member.email),
		initials: initialsOf(member.email),
		canOwn: canOwnStories(member.role),
	}
}

/** "WS" for will.smith@example.com, "WI" for will@example.com. */
export function initialsOf(email: string): string {
	const local = displayName(email)
	const parts = local.split(/[._+-]+/).filter(Boolean)
	const letters = parts.length >= 2 ? `${parts[0].charAt(0)}${parts[1].charAt(0)}` : (parts[0] ?? local).slice(0, 2)
	return letters.toUpperCase() || '?'
}

export function storyOwner(user: { id: string; email: string }): StoryOwner {
	return { userId: user.id, email: user.email, name: displayName(user.email), initials: initialsOf(user.email) }
}

/** The public sees initials and nothing that names or identifies the person. */
export function ownersFor(access: BoardAccess, owners: StoryOwner[]): StoryOwner[] {
	return seesNames(access) ? owners : owners.map(o => ({ userId: null, email: null, name: null, initials: o.initials }))
}

const squash = (text: string) => text.toLowerCase().replace(/[^a-z0-9]/g, '')

/** A Pivotal name or email matches a member by email, or by name against the email's local part ("Priya Nair" is priya.nair@). */
export function matchesMember(name: string, email: string): boolean {
	const wanted = name.trim().toLowerCase()
	if (wanted === '') return false
	return wanted === email.toLowerCase() || (squash(wanted) !== '' && squash(wanted) === squash(displayName(email)))
}
