import { z } from 'zod'

export const LiveMessage = z.object({ type: z.literal('changed'), at: z.number() })
export type LiveMessage = z.infer<typeof LiveMessage>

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
