import type { AppLoadContext } from 'react-router'

/** The slice of the BOARD_LIVE binding the notifier uses, so tests can pass a fake. */
export interface BoardLiveNamespace<Id> {
	idFromName(name: string): Id
	get(id: Id): { changed(): Promise<unknown>; revokeViewers(): Promise<unknown> }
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

type Waiter = { waitUntil(promise: Promise<unknown>): void }
type Notifier = (projectId: string) => void

// Keyed by the request's Prisma client, so the shared write helpers can notify without every caller passing context.
const notifiers = new WeakMap<object, Notifier>()

/** Called by getPrisma: writes made through this client notify after the response, never delaying or failing it. */
export function notifyWritesThrough<Id>(client: object, cloudflare: { env: LiveEnv<Id>; ctx: Waiter }): void {
	notifiers.set(client, projectId => cloudflare.ctx.waitUntil(notifyProject(cloudflare.env, projectId)))
}

/** Every story, label or comment write calls this after it lands. A client from a test has no notifier and does nothing. */
export function projectChanged(client: object, ...projectIds: string[]): void {
	const notify = notifiers.get(client)
	if (!notify) return
	for (const projectId of new Set(projectIds)) notify(projectId)
}

export function revokeViewersLater(context: AppLoadContext, projectId: string): void {
	context.cloudflare.ctx.waitUntil(revokeViewers(context.cloudflare.env, projectId))
}
