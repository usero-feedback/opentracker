import { DurableObject } from 'cloudflare:workers'
import { type BoardAccess } from '~/utils/board-access'
import { CLOSE_REVOKED, LIVE_PING, LIVE_PONG, type LiveMessage } from './messages'

function accessOf(ws: WebSocket): BoardAccess | null {
	const attachment: unknown = ws.deserializeAttachment()
	if (typeof attachment !== 'object' || attachment === null || !('access' in attachment)) return null
	return attachment.access === 'owner' || attachment.access === 'viewer' ? attachment.access : null
}

/** One per project (idFromName(projectId)), holding that board's open sockets. Hibernates while nothing happens. */
export class BoardLive extends DurableObject<Env> {
	constructor(ctx: DurableObjectState, env: Env) {
		super(ctx, env)
		ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair(LIVE_PING, LIVE_PONG))
	}

	// Only handleLiveSocket reaches this, after the board access check.
	async fetch(request: Request): Promise<Response> {
		const access = new URL(request.url).searchParams.get('access')
		if (access !== 'owner' && access !== 'viewer') return new Response('Missing access', { status: 400 })
		if (request.headers.get('Upgrade') !== 'websocket') return new Response('Expected WebSocket', { status: 426 })
		const [client, server] = Object.values(new WebSocketPair())
		this.ctx.acceptWebSocket(server)
		server.serializeAttachment({ access })
		return new Response(null, { status: 101, webSocket: client })
	}

	/** Tells every open board to reload. Returns how many sockets heard it. */
	async changed(): Promise<number> {
		const message = JSON.stringify({ type: 'changed', at: Date.now() } satisfies LiveMessage)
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

	/** The board went private: viewers lose the feed. */
	async revokeViewers(): Promise<number> {
		let closed = 0
		for (const ws of this.ctx.getWebSockets()) {
			if (accessOf(ws) === 'owner') continue
			try {
				ws.close(CLOSE_REVOKED, 'Board is private')
				closed++
			} catch (error) {
				console.error('BoardLive close failed:', error)
			}
		}
		return closed
	}

	async webSocketMessage(): Promise<void> {
		// Clients only ping, which the auto response answers.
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
