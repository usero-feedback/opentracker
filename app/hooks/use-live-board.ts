import { useCallback, useEffect, useRef, useState } from 'react'
import { useFetchers, useLoaderData, useNavigation, useParams, useRevalidator } from 'react-router'
import { boardActivity, PendingReload } from '~/live/board-reload'
import { connectLive, type LiveSocket } from '~/live/live-socket'
import { liveSocketPath } from '~/live/messages'

const DEBOUNCE_MS = 300
const PING_MS = 30_000

// "Offline" only means no internet: a board served from this machine still answers
function serverAnswers(): Promise<boolean> {
	return fetch('/favicon.ico', { method: 'HEAD', cache: 'no-store' }).then(
		() => true,
		() => false,
	)
}

/** Reloads the board when its project changes anywhere, waiting out drags (paused), in-flight saves and hidden tabs. */
export function useLiveBoard({ paused }: { paused: boolean }): void {
	const { projectId } = useParams()
	const revalidator = useRevalidator()
	const navigation = useNavigation()
	const fetchers = useFetchers()
	const loaderData: unknown = useLoaderData()

	const activity = boardActivity({ navigation: navigation.state, revalidation: revalidator.state, fetchers })
	const loading = activity.loading
	const busy = paused || activity.busy

	const [reload] = useState(() => new PendingReload())
	const live = useRef<LiveSocket | null>(null)
	const timer = useRef<ReturnType<typeof setTimeout> | null>(null)
	const busyRef = useRef(busy)
	const revalidate = useRef(revalidator.revalidate)
	useEffect(() => {
		busyRef.current = busy
		revalidate.current = revalidator.revalidate
	})

	const flushSoon = useCallback(() => {
		if (timer.current !== null) clearTimeout(timer.current)
		// A hidden or disconnected tab keeps the change pending and reloads once when it's back
		const ready = () => reload.pending && !busyRef.current && !document.hidden && !live.current?.isDown()
		timer.current = setTimeout(async () => {
			timer.current = null
			if (!ready()) return
			// A socket can outlive the network, and a failed reload swaps the board for an error page
			if (!navigator.onLine && (!(await serverAnswers()) || !ready())) return
			reload.reloading()
			void revalidate.current()
		}, DEBOUNCE_MS)
	}, [reload])

	const markChanged = useCallback(() => {
		reload.changed()
		flushSoon()
	}, [reload, flushSoon])

	const wasLoading = useRef(false)
	useEffect(() => {
		if (loading === wasLoading.current) return
		wasLoading.current = loading
		if (loading) reload.loadStarted(loaderData)
		else reload.loadEnded(loaderData)
	}, [loading, loaderData, reload])

	useEffect(() => {
		if (!busy && reload.pending) flushSoon()
	}, [busy, reload, flushSoon])

	useEffect(() => {
		if (!projectId) return
		const url = new URL(liveSocketPath(projectId), window.location.href)
		url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:'
		const socket = connectLive(url, markChanged)
		live.current = socket
		const ping = setInterval(socket.ping, PING_MS)
		const onVisible = () => {
			if (document.visibilityState !== 'visible') return
			if (reload.pending) flushSoon()
			socket.reconnectNow()
		}
		window.addEventListener('online', socket.replace)
		document.addEventListener('visibilitychange', onVisible)

		return () => {
			clearInterval(ping)
			window.removeEventListener('online', socket.replace)
			document.removeEventListener('visibilitychange', onVisible)
			socket.stop()
			live.current = null
		}
	}, [projectId, markChanged, flushSoon, reload])

	useEffect(
		() => () => {
			if (timer.current !== null) clearTimeout(timer.current)
		},
		[],
	)
}
