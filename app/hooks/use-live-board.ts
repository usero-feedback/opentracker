import { useCallback, useEffect, useRef } from 'react'
import { useFetchers, useNavigation, useParams, useRevalidator } from 'react-router'
import { CLOSE_REVOKED, LIVE_PING, liveSocketPath, parseLiveMessage, reconnectDelay } from '~/live/messages'

const DEBOUNCE_MS = 300
const PING_MS = 30_000

/** Reloads the board when its project changes anywhere, waiting out drags (paused), in-flight saves and hidden tabs. */
export function useLiveBoard({ paused }: { paused: boolean }): void {
	const { projectId } = useParams()
	const revalidator = useRevalidator()
	const navigation = useNavigation()
	const fetchers = useFetchers()

	const loading = navigation.state === 'loading' || revalidator.state === 'loading' || fetchers.some(f => f.state === 'loading')
	const busy = paused || loading || navigation.state !== 'idle' || fetchers.some(f => f.state !== 'idle')

	const pending = useRef(false)
	const timer = useRef<ReturnType<typeof setTimeout> | null>(null)
	const busyRef = useRef(busy)
	const revalidate = useRef(revalidator.revalidate)
	useEffect(() => {
		busyRef.current = busy
		revalidate.current = revalidator.revalidate
	})

	const flushSoon = useCallback(() => {
		if (timer.current !== null) clearTimeout(timer.current)
		timer.current = setTimeout(() => {
			timer.current = null
			// A hidden tab keeps the change pending and reloads once when it's shown again
			if (!pending.current || busyRef.current || document.hidden) return
			pending.current = false
			void revalidate.current()
		}, DEBOUNCE_MS)
	}, [])

	const markChanged = useCallback(() => {
		pending.current = true
		flushSoon()
	}, [flushSoon])

	// A load that starts after the change already fetches it, so the sender's own echo costs nothing
	useEffect(() => {
		if (loading) pending.current = false
	}, [loading])

	useEffect(() => {
		if (!busy && pending.current) flushSoon()
	}, [busy, flushSoon])

	useEffect(() => {
		if (!projectId) return
		let socket: WebSocket | null = null
		let attempt = 0
		let stopped = false
		let retry: ReturnType<typeof setTimeout> | null = null

		const connect = () => {
			retry = null
			const url = new URL(liveSocketPath(projectId), window.location.href)
			url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:'
			const ws = new WebSocket(url)
			socket = ws
			ws.onopen = () => {
				// Changes made while we were disconnected never reached us
				if (attempt > 0) markChanged()
				attempt = 0
			}
			ws.onmessage = event => {
				if (parseLiveMessage(event.data)?.type === 'changed') markChanged()
			}
			ws.onclose = event => {
				if (socket === ws) socket = null
				if (stopped) return
				// Access was taken away: one reload shows it, and there is nothing to reconnect to
				if (event.code === CLOSE_REVOKED) return markChanged()
				retry = setTimeout(connect, reconnectDelay(attempt++))
			}
		}

		const ping = setInterval(() => {
			if (socket?.readyState === WebSocket.OPEN) socket.send(LIVE_PING)
		}, PING_MS)

		// Reconnecting reloads on open, covering changes the dropped socket missed
		const reconnectNow = () => {
			if (retry === null) return
			clearTimeout(retry)
			connect()
		}
		const onVisible = () => {
			if (document.visibilityState !== 'visible') return
			if (pending.current) flushSoon()
			reconnectNow()
		}
		// Back online: skip the rest of the backoff, which can run 30 s after a long drop
		window.addEventListener('online', reconnectNow)
		document.addEventListener('visibilitychange', onVisible)
		connect()

		return () => {
			stopped = true
			clearInterval(ping)
			if (retry !== null) clearTimeout(retry)
			window.removeEventListener('online', reconnectNow)
			document.removeEventListener('visibilitychange', onVisible)
			socket?.close()
		}
	}, [projectId, markChanged, flushSoon])

	useEffect(
		() => () => {
			if (timer.current !== null) clearTimeout(timer.current)
		},
		[],
	)
}
