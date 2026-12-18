import { seesNames, type BoardAccess } from './board-access'
import { ownersFor, type StoryOwner } from './owners'

// Key names are labels the owner chose; one that is an email shows only its local part on the board
export function keyDisplayName(name: string): string {
	const trimmed = name.trim()
	return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmed) ? trimmed.slice(0, trimmed.indexOf('@')) : trimmed
}

/** The public sees that an agent started a story, never the key's name; members and invited viewers see it. */
export function startedByFor(access: BoardAccess, startedBy: string | null): string | null {
	return !seesNames(access) && startedBy !== null ? 'agent' : startedBy
}

/** Strips key and people names from stories for the public; owners keep only their initials. */
export function storiesFor<
	T extends { startedBy: string | null; requestedBy: string | null; requestedById: string | null; owners: StoryOwner[] },
>(access: BoardAccess, stories: T[]): T[] {
	return seesNames(access)
		? stories
		: stories.map(story => ({
				...story,
				startedBy: startedByFor(access, story.startedBy),
				requestedBy: null,
				requestedById: null,
				owners: ownersFor(access, story.owners),
			}))
}

/** "now", "12m", "3h", "2d": how long a story has been started. */
export function startedAgo(startedAt: Date, now: Date): string {
	const minutes = Math.floor((now.getTime() - startedAt.getTime()) / 60_000)
	if (minutes < 1) return 'now'
	if (minutes < 60) return `${minutes}m`
	const hours = Math.floor(minutes / 60)
	if (hours < 24) return `${hours}h`
	return `${Math.floor(hours / 24)}d`
}

export function startedAgoLong(startedAt: Date, now: Date): string {
	const short = startedAgo(startedAt, now)
	if (short === 'now') return 'just now'
	const unit = { m: 'minute', h: 'hour', d: 'day' }[short.slice(-1)] ?? 'minute'
	const count = Number(short.slice(0, -1))
	return `${count} ${unit}${count === 1 ? '' : 's'} ago`
}
