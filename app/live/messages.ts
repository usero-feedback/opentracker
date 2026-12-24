import { z } from 'zod'

/** The most stories a message names, and a board asks for at once; past that it is a bulk change. */
export const MAX_NAMED_STORIES = 50

/** What a write changed on its project's board: these stories, or more than it can name. */
export type ChangedStories = readonly string[] | 'everything'

/** One request's changes to a project; `n` counts them, so a missed one leaves a gap. */
export interface NumberedChange {
	n: number
	stories: ChangedStories
}

// A tab from before `n` and `stories` reads only the first two and reloads. Without them, or with ones it can't read, a new tab does too
export const LiveMessage = z.object({
	type: z.literal('changed'),
	at: z.number(),
	n: z.number().int().optional().catch(undefined),
	/** Missing for everything */
	stories: z.array(z.string()).optional().catch(undefined),
})
export type LiveMessage = z.infer<typeof LiveMessage>

/** Without a change, one that couldn't be numbered: every board then reloads in full. */
export function changedMessage(change?: NumberedChange, at = Date.now()): string {
	const stories = !change || change.stories === 'everything' ? undefined : [...change.stories]
	return JSON.stringify({ type: 'changed', at, n: change?.n, stories } satisfies LiveMessage)
}

// The client's keepalive; the runtime answers it without waking the Durable Object.
export const LIVE_PING = 'ping'
export const LIVE_PONG = 'pong'

// Sent when a board goes private; the client stops reconnecting.
export const CLOSE_REVOKED = 4403

export function liveSocketPath(projectId: string): string {
	return `/tracker/${projectId}/live`
}

export function parseLiveMessage(raw: unknown): LiveMessage | null {
	if (typeof raw !== 'string') return null
	try {
		return LiveMessage.safeParse(JSON.parse(raw)).data ?? null
	} catch {
		return null
	}
}

/** Exponential backoff from 1 s to 30 s, jittered so a deploy's reconnects don't land at once. */
export function reconnectDelay(attempt: number, random = Math.random()): number {
	const ceiling = Math.min(30_000, 1_000 * 2 ** attempt)
	return Math.round(ceiling * (0.5 + random * 0.5))
}
