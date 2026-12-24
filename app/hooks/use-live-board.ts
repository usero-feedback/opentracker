import { useCallback, useEffect, useRef, useState } from 'react'
import { useFetchers, useNavigation, useParams, useRevalidator } from 'react-router'
import type { TrackerLoaderData } from '~/components/tracker/types'
import { boardCache } from '~/live/board-cache'
import { boardActivity, PendingReload } from '~/live/board-reload'
import { earlyBoards } from '~/live/early-boards'
import { connectLive } from '~/live/live-socket'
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
export function useLiveBoard(loaderData: TrackerLoaderData, { paused }: { paused: boolean }): void {
	const { projectId } = useParams()
	const revalidator = useRevalidator()
	const navigation = useNavigation()
	const fetchers = useFetchers()

	// A reload that fails keeps what is on screen; leaving the board forgets it
	const shown = useRef(loaderData)
	useEffect(() => {
		shown.current = loaderData
		if (projectId) boardCache.show(projectId, loaderData)
	}, [projectId, loaderData])
	useEffect(() => () => boardCache.leave(), [])

	const activity = boardActivity({ navigation: navigation.state, revalidation: revalidator.state, fetchers })
	const loading = activity.loading
	const busy = paused || activity.busy

	const [reload] = useState(() => new PendingReload())
	const timer = useRef<ReturnType<typeof setTimeout> | null>(null)
	const busyRef = useRef(busy)
	const revalidate = useRef(revalidator.revalidate)
	useEffect(() => {
		busyRef.current = busy
		revalidate.current = revalidator.revalidate
	})

	const flushSoon = useCallback(() => {
		if (timer.current !== null) clearTimeout(timer.current)
		// A hidden tab keeps the change pending and reloads once when it's back
		const ready = () => reload.pending && !busyRef.current && !document.hidden
		timer.current = setTimeout(
			async () => {
				timer.current = null
				if (!ready()) return
				// A socket can outlive the network, so ask before a reload that would only fail
				if (!navigator.onLine && (!(await serverAnswers()) || !ready())) return
				reload.reloading()
				void revalidate.current()
				// After a failed reload the next one waits longer each time
			},
			Math.max(DEBOUNCE_MS, boardCache.retryIn()),
		)
	}, [reload])

	const markChanged = useCallback(() => {
		reload.changed()
		flushSoon()
	}, [reload, flushSoon])

	const wasLoading = useRef(false)
	const loadsSeen = useRef(boardCache.loads)
	useEffect(() => {
		if (loading === wasLoading.current) return
		wasLoading.current = loading
		if (loading) return reload.loadStarted(loaderData)
		reload.loadEnded(loaderData, boardCache.loads !== loadsSeen.current)
		loadsSeen.current = boardCache.loads
	}, [loading, loaderData, reload])

	useEffect(() => {
		if (!busy && reload.pending) flushSoon()
	}, [busy, reload, flushSoon])

	useEffect(() => {
		if (!projectId) return
		const url = new URL(liveSocketPath(projectId), window.location.href)
		url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:'
		const socket = connectLive(url, markChanged, { missed: earlyBoards.wasEarly(shown.current) })
		const ping = setInterval(socket.ping, PING_MS)
		const onVisible = () => {
			if (document.visibilityState !== 'visible') return
			if (reload.pending) flushSoon()
			socket.reconnectNow()
		}
		const onOnline = () => {
			boardCache.retryNow()
			socket.replace()
			// A revoked socket is never replaced, so nothing else would run the reload it asked for
			if (reload.pending) flushSoon()
		}
		window.addEventListener('online', onOnline)
		document.addEventListener('visibilitychange', onVisible)

		return () => {
			clearInterval(ping)
			window.removeEventListener('online', onOnline)
			document.removeEventListener('visibilitychange', onVisible)
			socket.stop()
		}
	}, [projectId, markChanged, flushSoon, reload])

	useEffect(
		() => () => {
			if (timer.current !== null) clearTimeout(timer.current)
		},
		[],
	)
}
