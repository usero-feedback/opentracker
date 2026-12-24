import type { AppLoadContext } from 'react-router'
import type { ChangedStories, NumberedChange } from './messages'

/** The slice of the BOARD_LIVE binding the notifier uses, so tests can pass a fake. */
export interface BoardLiveNamespace<Id> {
	idFromName(name: string): Id
	get(id: Id): {
		changed(change?: NumberedChange): Promise<unknown>
		revokeViewers(): Promise<unknown>
		revokeUser(userId: string): Promise<unknown>
	}
}

export type LiveEnv<Id = unknown> = { BOARD_LIVE: BoardLiveNamespace<Id> }

/** Tells the project's open boards what changed. Never throws: after a missed call the next number shows them the gap. */
export async function notifyProject<Id>(env: LiveEnv<Id>, projectId: string, change?: NumberedChange): Promise<void> {
	try {
		await env.BOARD_LIVE.get(env.BOARD_LIVE.idFromName(projectId)).changed(change)
	} catch (error) {
		console.error(`notifyProject failed (projectId=${projectId}):`, error)
	}
}

/** Closes public viewers' sockets once a board goes private. */
export async function revokeViewers<Id>(env: LiveEnv<Id>, projectId: string): Promise<void> {
	try {
		await env.BOARD_LIVE.get(env.BOARD_LIVE.idFromName(projectId)).revokeViewers()
	} catch (error) {
		console.error(`revokeViewers failed (projectId=${projectId}):`, error)
	}
}

/** Closes someone's open boards on a project. */
export async function revokeUser<Id>(env: LiveEnv<Id>, projectId: string, userId: string): Promise<void> {
	try {
		await env.BOARD_LIVE.get(env.BOARD_LIVE.idFromName(projectId)).revokeUser(userId)
	} catch (error) {
		console.error(`revokeUser failed (projectId=${projectId}):`, error)
	}
}

/** What one request changed, by project: the stories whose cards differ now, or everything. */
export type LiveChanges = Map<string, Set<string> | 'everything'>

// Keyed by the request's Prisma client, so the shared write helpers can record changes without every caller passing context.
const requestChanges = new WeakMap<object, LiveChanges>()

/** Called by getPrisma: writes made through this client add what they change to the request's changes. */
export function notifyWritesThrough(client: object, changes: LiveChanges): void {
	requestChanges.set(client, changes)
}

/**
 * Every write that shows on a board calls this first: boards hear once the request is over, even of a write whose answer was lost.
 * Name each story whose own card changes; the ones waiting for it are found when boards ask, unless the write takes that away too.
 * No stories means only the project's labels. A client from a test has no request and does nothing.
 */
export function projectChanged(client: object, projectId: string, stories: ChangedStories): void {
	const changes = requestChanges.get(client)
	if (!changes) return
	const known = changes.get(projectId)
	if (stories === 'everything' || known === 'everything') changes.set(projectId, 'everything')
	else changes.set(projectId, new Set([...(known ?? []), ...stories]))
}

/** A deleted project has no number to raise, so its boards are told without one, reload, and see that it is gone. */
export function projectDeletedLater(context: AppLoadContext, projectId: string): void {
	context.cloudflare.ctx.waitUntil(notifyProject(context.cloudflare.env, projectId))
}

export function revokeViewersLater(context: AppLoadContext, projectId: string): void {
	context.cloudflare.ctx.waitUntil(revokeViewers(context.cloudflare.env, projectId))
}

export function revokeUserLater(context: AppLoadContext, projectId: string, userId: string): void {
	context.cloudflare.ctx.waitUntil(revokeUser(context.cloudflare.env, projectId, userId))
}
