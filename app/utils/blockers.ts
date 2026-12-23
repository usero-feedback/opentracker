import { isSettled } from './story-position'
import type { StoryState } from './tracker-db.server'

/** A story another one waits for. */
export interface StoryBlocker {
	id: string
	number: number
	title: string
	state: StoryState
}

/** The most stories one story can wait for. */
export const MAX_BLOCKERS = 20

/** What the blocked state is worked out from; blockers is left out when there are none, and by servers from before it existed. */
export interface Blockable {
	blockedReason: string | null
	blockers?: readonly StoryBlocker[]
}

/** The stories it still waits for: a blocker is open until its story is accepted or closed, and again if that is undone. */
export function openBlockers({ blockers = [] }: Pick<Blockable, 'blockers'>): StoryBlocker[] {
	return blockers.filter(b => !isSettled(b.state))
}

/** A story as a page gets it. A tab opened before stories could close can't draw a closed blocker, so those come apart. */
export interface SentBlockers {
	blockers?: readonly StoryBlocker[]
	closedBlockers?: readonly StoryBlocker[]
}

export function sendClosedApart<T extends { blockers?: StoryBlocker[] }>(story: T): T & { closedBlockers?: StoryBlocker[] } {
	const closed = story.blockers?.filter(b => b.state === 'closed') ?? []
	if (closed.length === 0) return story
	return { ...story, blockers: story.blockers?.filter(b => b.state !== 'closed'), closedBlockers: closed }
}

/** Every blocker of a story a page got, by number. */
export function allBlockers({ blockers = [], closedBlockers = [] }: SentBlockers): readonly StoryBlocker[] {
	return closedBlockers.length === 0 ? blockers : [...blockers, ...closedBlockers].sort((a, b) => a.number - b.number)
}

export function isBlocked(story: Blockable): boolean {
	return story.blockedReason !== null || openBlockers(story).length > 0
}

/** How people read a story's number, in history and in text. */
export const storyName = (number: number) => `TR-${number}`

const MAX_NAMED = 5

const asIs = (text: string) => text

/** What blocks it, one entry each: the note, then the stories still open; a long list ends in "15 more". */
export function blockedBy(story: Blockable, shorten = asIs): string[] {
	const open = openBlockers(story).map(b => `${storyName(b.number)} ${shorten(b.title)}`)
	const named = open.length > MAX_NAMED + 1 ? [...open.slice(0, MAX_NAMED), `${open.length - MAX_NAMED} more`] : open
	return story.blockedReason === null ? named : [shorten(story.blockedReason), ...named]
}

/** Why it is blocked, in one line; null when it isn't. */
export function blockedText(story: Blockable): string | null {
	const by = blockedBy(story)
	return by.length === 0 ? null : `Blocked${story.blockedReason === null ? ' by' : ':'} ${by.join(', ')}`
}

const ASKED_MAX = 80

// A browser cuts off a long dialog, and the question comes last
function forDialog(text: string): string {
	const letters = [...text.replace(/\s+/g, ' ')]
	return letters.length > ASKED_MAX
		? `${letters
				.slice(0, ASKED_MAX - 1)
				.join('')
				.trimEnd()}…`
		: letters.join('')
}

/** What accepting it asks first; null when nothing blocks it. */
export function acceptQuestion(story: Blockable): string | null {
	const by = blockedBy(story, forDialog)
	if (by.length === 0) return null
	const lead = `This story is blocked${story.blockedReason === null ? ' by' : ''}`
	const what =
		by.length > 1 ? `${lead}:\n${by.join('\n')}` : story.blockedReason === null ? `${lead} ${by[0]}` : `${lead}: ${by[0]}`
	return `${what}\n\nAccept it anyway?`
}

/** Who waits for whom, by id or number. */
export type Waits<K> = ReadonlyMap<K, readonly K[]>

export function waitsOf<K>(pairs: Iterable<readonly [waiting: K, blocker: K]>): Map<K, K[]> {
	const waits = new Map<K, K[]>()
	for (const [waiting, blocker] of pairs) {
		const blockers = waits.get(waiting)
		if (blockers) blockers.push(blocker)
		else waits.set(waiting, [blocker])
	}
	return waits
}

/** The shortest chain by which one story already waits for another, both ends included; null when it doesn't. */
export function waitChain<K>(waits: Waits<K>, from: K, to: K): K[] | null {
	const cameFrom = new Map<K, K | null>([[from, null]])
	const queue: K[] = [from]
	for (const at of queue) {
		if (at === to) {
			const chain: K[] = []
			for (let step: K | null | undefined = at; step !== null && step !== undefined; step = cameFrom.get(step))
				chain.unshift(step)
			return chain
		}
		for (const next of waits.get(at) ?? []) {
			if (cameFrom.has(next)) continue
			cameFrom.set(next, at)
			queue.push(next)
		}
	}
	return null
}
