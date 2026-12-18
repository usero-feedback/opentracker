import { useCallback, useEffect, useRef, useState } from 'react'
import { useFetchers, useLoaderData, useNavigation, useParams, useRevalidator } from 'react-router'
import { boardActivity, PendingReload } from '~/live/board-reload'
import { connectLive } from '~/live/live-socket'
import { liveSocketPath } from '~/live/messages'

const DEBOUNCE_MS = 300
const PING_MS = 30_000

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
			// A hidden or offline tab keeps the change pending and reloads once when it's back
			if (!reload.pending || busyRef.current || document.hidden || !navigator.onLine) return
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
		const live = connectLive(url, markChanged)
		const ping = setInterval(live.ping, PING_MS)
		const onVisible = () => {
			if (document.visibilityState !== 'visible') return
			if (reload.pending) flushSoon()
			live.reconnectNow()
		}
		window.addEventListener('online', live.replace)
		document.addEventListener('visibilitychange', onVisible)

		return () => {
			clearInterval(ping)
			window.removeEventListener('online', live.replace)
			document.removeEventListener('visibilitychange', onVisible)
			live.stop()
		}
	}, [projectId, markChanged, flushSoon, reload])

	useEffect(
		() => () => {
			if (timer.current !== null) clearTimeout(timer.current)
		},
		[],
	)
}
