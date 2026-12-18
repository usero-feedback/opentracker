import type { Actor, StoryChange } from '~/utils/story-events.server'

/** A story as payloads show it. */
export interface StorySnapshot {
	id: string
	number: number
	title: string
	type: string
	state: string
	points: number | null
	labels: string[]
	owners: string[]
}

export interface EpicChange {
	field: 'created' | 'name' | 'description' | 'position' | 'deleted'
	from: string | number | null
	to: string | number | null
}

type QueuedDetail =
	| { kind: 'story'; storyId: string; changes: StoryChange[] }
	// Read before the delete, since the row is gone by the time it is sent
	| { kind: 'deleted'; story: StorySnapshot }
	| { kind: 'comment'; storyId: string; comment: { id: string; content: string } }
	| { kind: 'epic'; epic: { id: string; name: string; description: string | null }; changes: EpicChange[] }
	| { kind: 'import'; stories: number }

/** One change a request made, waiting to be sent once the response is out. */
export type QueuedEvent = { projectId: string; actor: Actor; at: Date } & QueuedDetail

// Keyed by the request's Prisma client, like the live board's changes
const requestQueues = new WeakMap<object, QueuedEvent[]>()

/** Called by getPrisma: changes made through this client queue their webhooks here. */
export function queueWebhooksThrough(client: object, queue: QueuedEvent[]): void {
	requestQueues.set(client, queue)
}

/** A client from a test has no queue and does nothing. */
export function queueWebhook(client: object, projectId: string, actor: Actor, detail: QueuedDetail): void {
	requestQueues.get(client)?.push({ projectId, actor, at: new Date(), ...detail })
}
