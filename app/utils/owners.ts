import { seesNames, type BoardAccess, type MemberRole } from './board-access'
import { displayName, emailName, type Person } from './person-name'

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

export function boardPerson({ role, ...person }: Omit<BoardPerson, 'canOwn'> & { role: MemberRole }): BoardPerson {
	return { ...person, canOwn: canOwnStories(role) }
}

/** "WS" for will.smith@example.com, "WI" for will@example.com. The only initials the public ever sees. */
export function emailInitials(email: string): string {
	const local = emailName(email)
	const parts = local.split(/[._+-]+/).filter(Boolean)
	const letters = parts.length >= 2 ? `${parts[0].charAt(0)}${parts[1].charAt(0)}` : (parts[0] ?? local).slice(0, 2)
	return letters.toUpperCase() || '?'
}

/** "ML" for Mary Ann Lee, "SA" for Sam; from the email without a chosen name. */
export function initialsOf({ email, name }: Person): string {
	const words = name?.match(/[\p{L}\p{N}][^\s-]*/gu)
	if (!words) return emailInitials(email)
	const first = Array.from(words[0])
	const last = words.length > 1 ? Array.from(words[words.length - 1])[0] : (first[1] ?? '')
	return `${first[0]}${last}`.toUpperCase()
}

/** How a project's team sees someone. */
export interface Called {
	name: string
	initials: string
	/** Only beside a name they chose, which anyone else could choose too */
	email: string | null
}

export function called(person: Person): Called {
	return { name: displayName(person), initials: initialsOf(person), email: person.name === null ? null : person.email }
}

export function storyOwner({ id, email }: { id: string; email: string }, { name, initials }: Called): StoryOwner {
	return { userId: id, email, name, initials }
}

/** You, who always see the name you chose. */
export function yourself(person: Person & { id: string }): StoryOwner {
	return storyOwner(person, called(person))
}

/** The public sees initials and nothing that names or identifies the person; a chosen name's initials would say more than the email's. */
export function ownersFor(access: BoardAccess, owners: StoryOwner[]): StoryOwner[] {
	if (seesNames(access)) return owners
	return owners.map(o => ({ userId: null, email: null, name: null, initials: o.email === null ? '?' : emailInitials(o.email) }))
}

const squash = (text: string) => text.toLowerCase().replace(/[^a-z0-9]/g, '')

/** A Pivotal name or email matches a member by email, or by name against the email's local part ("Priya Nair" is priya.nair@). */
export function matchesMember(name: string, email: string): boolean {
	const wanted = name.trim().toLowerCase()
	if (wanted === '') return false
	return wanted === email.toLowerCase() || (squash(wanted) !== '' && squash(wanted) === squash(emailName(email)))
}
