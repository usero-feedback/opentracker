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

/** The stories it still waits for: a blocker is open until its story is accepted, and again if that is undone. */
export function openBlockers({ blockers = [] }: Pick<Blockable, 'blockers'>): StoryBlocker[] {
	return blockers.filter(b => b.state !== 'accepted')
}

export function isBlocked(story: Blockable): boolean {
	return story.blockedReason !== null || openBlockers(story).length > 0
}

/** How people read a story's number, in history and in text. */
export const storyName = (number: number) => `TR-${number}`

/** Why it is blocked, in one line: the note, then the stories it waits for; null when it isn't. */
export function blockedText(story: Blockable): string | null {
	const open = openBlockers(story).map(b => storyName(b.number))
	const waiting = open.length === 0 ? [] : [`Waiting for ${open.join(', ')}`]
	const parts = [...(story.blockedReason === null ? [] : [story.blockedReason]), ...waiting]
	return parts.length === 0 ? null : parts.join(' · ')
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
			for (let step: K | null | undefined = at; step !== null && step !== undefined; step = cameFrom.get(step)) chain.unshift(step)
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
