import { DurableObject } from 'cloudflare:workers'
import { isMemberRole, type BoardAccess } from '~/utils/board-access'
import { changedMessage, CLOSE_REVOKED, LIVE_PING, LIVE_PONG, type NumberedChange } from './messages'

// Per pool (members in any role, the public), per project
export const MAX_SOCKETS = 50
const CLOSE_POLICY = 1008

interface SocketTag {
	access: BoardAccess
	userId: string | null
}

function parseAccess(value: unknown): BoardAccess | null {
	return value === 'public' || isMemberRole(value) ? value : null
}

function tagOf(ws: WebSocket): SocketTag | null {
	const attachment: unknown = ws.deserializeAttachment()
	if (typeof attachment !== 'object' || attachment === null || !('access' in attachment)) return null
	const access = parseAccess(attachment.access)
	if (!access) return null
	const userId = 'userId' in attachment && typeof attachment.userId === 'string' ? attachment.userId : null
	return { access, userId }
}

/** One per project (idFromName(projectId)), holding that board's open sockets. Hibernates while nothing happens. */
export class BoardLive extends DurableObject<Env> {
	constructor(ctx: DurableObjectState, env: Env) {
		super(ctx, env)
		ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair(LIVE_PING, LIVE_PONG))
	}

	// Only handleLiveSocket reaches this, after the board access check.
	async fetch(request: Request): Promise<Response> {
		const params = new URL(request.url).searchParams
		const access = parseAccess(params.get('access'))
		if (!access) return new Response('Missing access', { status: 400 })
		if (request.headers.get('Upgrade') !== 'websocket') return new Response('Expected WebSocket', { status: 426 })
		// Members and the public are counted apart, so a crowd on a public board never locks the team out
		const onTeam = (a: BoardAccess) => a !== 'public'
		const open = this.ctx.getWebSockets().filter(ws => onTeam(tagOf(ws)?.access ?? 'public') === onTeam(access)).length
		if (open >= MAX_SOCKETS) return new Response('Too many open boards', { status: 503 })
		const [client, server] = Object.values(new WebSocketPair())
		this.ctx.acceptWebSocket(server)
		server.serializeAttachment({ access, userId: params.get('userId') } satisfies SocketTag)
		return new Response(null, { status: 101, webSocket: client })
	}

	/** Tells every open board what changed; a Worker from before changes had numbers passes none. Returns how many sockets heard it. */
	async changed(change?: NumberedChange): Promise<number> {
		const message = changedMessage(change)
		let sent = 0
		for (const ws of this.ctx.getWebSockets()) {
			try {
				ws.send(message)
				sent++
			} catch (error) {
				console.error('BoardLive send failed:', error)
			}
		}
		return sent
	}

	private closeWhere(match: (tag: SocketTag | null) => boolean, reason: string): number {
		let closed = 0
		for (const ws of this.ctx.getWebSockets()) {
			if (!match(tagOf(ws))) continue
			try {
				ws.close(CLOSE_REVOKED, reason)
				closed++
			} catch (error) {
				console.error('BoardLive close failed:', error)
			}
		}
		return closed
	}

	/** The board went private: everyone who isn't a member loses the feed. */
	async revokeViewers(): Promise<number> {
		return this.closeWhere(tag => tag === null || tag.access === 'public', 'Board is private')
	}

	/** Someone lost access, removed from the project or their sessions ended: their open boards lose the feed. */
	async revokeUser(userId: string): Promise<number> {
		return this.closeWhere(tag => tag?.userId === userId, 'Access ended')
	}

	// Clients only ping, which the auto response answers; anything else is never broadcast and closes the socket
	async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): Promise<void> {
		if (message === LIVE_PING) return
		ws.close(CLOSE_POLICY, 'Clients only ping')
	}

	async webSocketClose(ws: WebSocket, code: number, reason: string): Promise<void> {
		try {
			ws.close(code, reason)
		} catch {
			// Already closed, or a reserved code like 1006 that close() refuses
		}
	}

	async webSocketError(_ws: WebSocket, error: unknown): Promise<void> {
		console.error('BoardLive socket error:', error)
	}
}
