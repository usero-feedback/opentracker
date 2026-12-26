import { CLOSE_REVOKED, LIVE_PING, parseLiveMessage, reconnectDelay, type LiveMessage } from './messages'

export interface LiveSocket {
	ping(): void
	/** Skips the rest of the backoff, which can run 30 s, if the socket is down. */
	reconnectNow(): void
	/** Opens a new socket even if this one looks fine: after a network drop a dead one can still report OPEN. */
	replace(): void
	stop(): void
}

// Tries in a row that never opened before the board is asked to reload anyway
const REFUSED_LIMIT = 2

/**
 * Keeps a socket to the board open; onChanged also runs when a new one opens after a gap, for changes missed in it. It gets the
 * message, or null when anything may have changed. A board loaded a while before it opened starts with such a gap: missed.
 */
export function connectLive(
	url: string | URL,
	onChanged: (message: LiveMessage | null) => void,
	{ missed = false } = {},
): LiveSocket {
	let socket: WebSocket | null = null
	let retry: ReturnType<typeof setTimeout> | null = null
	let attempt = 0
	let refused = 0
	let ended = false

	const connect = () => {
		if (retry !== null) clearTimeout(retry)
		retry = null
		const ws = new WebSocket(url)
		socket = ws
		ws.onopen = () => {
			attempt = 0
			refused = 0
			if (missed) onChanged(null)
			missed = false
		}
		ws.onmessage = event => {
			const message = parseLiveMessage(event.data)
			if (message) onChanged(message)
		}
		ws.onclose = event => {
			socket = null
			// Access was taken away: one reload shows it, and there is nothing to reconnect to
			if (event.code === CLOSE_REVOKED) {
				ended = true
				return onChanged(null)
			}
			missed = true
			// Access taken away while this board was disconnected looks like this; a reload tells
			if (attempt > 0 && ++refused === REFUSED_LIMIT) onChanged(null)
			retry = setTimeout(connect, reconnectDelay(attempt++))
		}
	}

	// Silences the old socket first, so its late close can't start a second connection
	const drop = () => {
		if (socket === null) return
		socket.onopen = socket.onmessage = socket.onclose = null
		socket.close()
		socket = null
	}

	connect()

	return {
		ping: () => {
			if (socket?.readyState === WebSocket.OPEN) socket.send(LIVE_PING)
		},
		reconnectNow: () => {
			if (retry !== null) connect()
		},
		replace: () => {
			if (ended) return
			drop()
			missed = true
			connect()
		},
		stop: () => {
			ended = true
			if (retry !== null) clearTimeout(retry)
			retry = null
			drop()
		},
	}
}
