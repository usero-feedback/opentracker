import { useCallback, useEffect, useRef, useState } from 'react'
import { useFetchers, useNavigation, useParams, useRevalidator } from 'react-router'
import type { TrackerLoaderData } from '~/components/tracker/types'
import { boardCache } from '~/live/board-cache'
import { boardActivity, PendingReload } from '~/live/board-reload'
import { earlyBoards } from '~/live/early-boards'
import { heardByProject } from '~/live/heard-changes'
import { connectLive } from '~/live/live-socket'
import { liveSocketPath, type LiveMessage } from '~/live/messages'
import { isPatching } from '~/live/patching'
import { iterationNumberAt } from '~/utils/iterations'

const DEBOUNCE_MS = 300
const PING_MS = 30_000
const CLOCK_MS = 30_000

// "Offline" only means no internet: a board served from this machine still answers
function serverAnswers(): Promise<boolean> {
	return fetch('/favicon.ico', { method: 'HEAD', cache: 'no-store' }).then(
		() => true,
		() => false,
	)
}

/** Whether Back or Forward opened this page. It says so for as long as the page is open. */
const isFromHistory = (): boolean =>
	performance
		.getEntriesByType('navigation')
		.some(entry => entry instanceof PerformanceNavigationTiming && entry.type === 'back_forward')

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
	const patching = projectId !== undefined && isPatching(projectId)
	const timer = useRef<ReturnType<typeof setTimeout> | null>(null)
	const busyRef = useRef(busy)
	const revalidate = useRef(revalidator.revalidate)
	useEffect(() => {
		busyRef.current = busy
		revalidate.current = revalidator.revalidate
	})

	// The board itself says what it lacks when boards are patched; a load that failed or was dropped is owed either way
	const owesReload = useCallback(
		() => reload.pending || (patching && projectId !== undefined && heardByProject.of(projectId).owedBy(shown.current) !== null),
		[reload, patching, projectId],
	)

	const flushSoon = useCallback(() => {
		if (timer.current !== null) clearTimeout(timer.current)
		// A hidden tab keeps the change pending and reloads once when it's back
		const ready = () => owesReload() && !busyRef.current && !document.hidden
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
	}, [reload, owesReload])

	const markChanged = useCallback(
		(message: LiveMessage | null) => {
			if (!patching || !projectId) reload.changed()
			else if (message) heardByProject.of(projectId).hear(message, shown.current)
			else heardByProject.of(projectId).missed()
			flushSoon()
		},
		[reload, patching, projectId, flushSoon],
	)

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
		if (!busy && owesReload()) flushSoon()
	}, [busy, owesReload, flushSoon])

	// A board can come without a change being heard since, and still lack one
	useEffect(() => {
		if (patching && owesReload()) flushSoon()
	}, [patching, loaderData, owesReload, flushSoon])

	useEffect(() => {
		if (!projectId) return
		const url = new URL(liveSocketPath(projectId), window.location.href)
		url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:'
		const socket = connectLive(url, markChanged, { missed: earlyBoards.wasEarly(shown.current) })
		const ping = setInterval(socket.ping, PING_MS)
		const onVisible = () => {
			if (document.visibilityState !== 'visible') return
			if (owesReload()) flushSoon()
			socket.reconnectNow()
		}
		const onOnline = () => {
			boardCache.retryNow()
			socket.replace()
			// A revoked socket is never replaced, so nothing else would run the reload it asked for
			if (owesReload()) flushSoon()
		}
		window.addEventListener('online', onOnline)
		document.addEventListener('visibilitychange', onVisible)

		return () => {
			clearInterval(ping)
			window.removeEventListener('online', onOnline)
			document.removeEventListener('visibilitychange', onVisible)
			socket.stop()
		}
	}, [projectId, markChanged, flushSoon, owesReload])

	// A patched board loads in full every 15 minutes, and when an iteration ends, whatever it has heard
	useEffect(() => {
		if (!patching || !projectId) return
		const check = () => {
			const iteration = iterationNumberAt(shown.current.project.calendar, new Date())
			if (heardByProject.of(projectId).isDue(shown.current, iteration)) flushSoon()
		}
		const heard = heardByProject.of(projectId)
		// Rebuilt from HTML the browser stored, however long ago
		if (isFromHistory() && heard.cameWithPage(shown.current)) {
			heard.missed()
			flushSoon()
		}
		check()
		const clock = setInterval(check, CLOCK_MS)
		// A computer that slept, or a hidden tab whose timers were held back
		document.addEventListener('visibilitychange', check)
		return () => {
			clearInterval(clock)
			document.removeEventListener('visibilitychange', check)
		}
	}, [patching, projectId, flushSoon])

	// The next visit starts with a new board, and nothing heard
	useEffect(() => {
		if (patching && projectId) return () => heardByProject.leave(projectId)
	}, [patching, projectId])

	useEffect(
		() => () => {
			if (timer.current !== null) clearTimeout(timer.current)
		},
		[],
	)
}
