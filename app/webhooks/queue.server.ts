import type { Actor, StoryChange } from '~/utils/story-events.server'

/** Events one request sends one by one; a `batch` event stands for the rest. */
export const MAX_EVENTS = 50
/** Stories a `batch` event names. */
export const MAX_BATCH_STORIES = 50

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
	// Story events past what one request sends or names
	| { kind: 'more'; events: number }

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

/** The same change on many stories, counting those no payload would show, so sending reads few stories however many changed. */
export function queueStoryWebhooks(
	client: object,
	projectId: string,
	actor: Actor,
	storyIds: readonly string[],
	changes: StoryChange[],
): void {
	const shown = storyIds.slice(0, MAX_EVENTS + MAX_BATCH_STORIES)
	for (const storyId of shown) queueWebhook(client, projectId, actor, { kind: 'story', storyId, changes })
	const events = storyIds.length - shown.length
	if (events > 0) queueWebhook(client, projectId, actor, { kind: 'more', events })
}
