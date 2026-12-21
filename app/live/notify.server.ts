import type { AppLoadContext } from 'react-router'

/** The slice of the BOARD_LIVE binding the notifier uses, so tests can pass a fake. */
export interface BoardLiveNamespace<Id> {
	idFromName(name: string): Id
	get(id: Id): { changed(): Promise<unknown>; revokeViewers(): Promise<unknown>; revokeUser(userId: string): Promise<unknown> }
}

export type LiveEnv<Id = unknown> = { BOARD_LIVE: BoardLiveNamespace<Id> }

/** Tells the project's open boards to reload. Never throws: a missed ping only delays a board until its next focus. */
export async function notifyProject<Id>(env: LiveEnv<Id>, projectId: string): Promise<void> {
	try {
		await env.BOARD_LIVE.get(env.BOARD_LIVE.idFromName(projectId)).changed()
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

type Waiter = { waitUntil(promise: Promise<unknown>): void }

// Keyed by the request's Prisma client, so the shared write helpers can record changes without every caller passing context.
const requestChanges = new WeakMap<object, Set<string>>()

/** Called by getPrisma: writes made through this client add their project to the request's set of changes. */
export function notifyWritesThrough(client: object, changes: Set<string>): void {
	requestChanges.set(client, changes)
}

/** Every story, label or comment write calls this after it lands. A client from a test has no set and does nothing. */
export function projectChanged(client: object, ...projectIds: string[]): void {
	const changes = requestChanges.get(client)
	if (!changes) return
	for (const projectId of projectIds) changes.add(projectId)
}

/** After the response: one ping per changed project, via waitUntil so it never delays or fails the request. */
export function flushProjectChanges<Id>(env: LiveEnv<Id>, ctx: Waiter, changes: Set<string>): void {
	for (const projectId of changes) ctx.waitUntil(notifyProject(env, projectId))
	changes.clear()
}

export function revokeViewersLater(context: AppLoadContext, projectId: string): void {
	context.cloudflare.ctx.waitUntil(revokeViewers(context.cloudflare.env, projectId))
}

export function revokeUserLater(context: AppLoadContext, projectId: string, userId: string): void {
	context.cloudflare.ctx.waitUntil(revokeUser(context.cloudflare.env, projectId, userId))
}
