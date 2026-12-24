import { useCallback, useContext, useEffect, useRef, type FocusEvent, type PointerEvent } from 'react'
import { preloadModule } from 'react-dom'
import { UNSAFE_FrameworkContext, useNavigation } from 'react-router'
import { boardCache } from '~/live/board-cache'
import { BOARD_ROUTE, fetchBoard } from '~/live/fetch-board'

// Long enough that a pointer crossing the page starts nothing
const HOVER_MS = 100
// Long enough for a finger to turn out to be scrolling
const TOUCH_MS = 50

function savesData(): boolean {
	const connection: unknown = 'connection' in navigator ? navigator.connection : null
	return typeof connection === 'object' && connection !== null && 'saveData' in connection && connection.saveData === true
}

interface BoardIntent {
	onPointerEnter: (e: PointerEvent) => void
	onPointerDown: (e: PointerEvent) => void
	onPointerLeave: () => void
	onPointerCancel: () => void
	onFocus: (e: FocusEvent) => void
	onBlur: () => void
	onClick: () => void
}

/** Handlers for a link to a board, or what holds one: the board starts loading on hover, focus or press. */
export function useBoardPrefetch(): (href: string) => BoardIntent {
	const timer = useRef<ReturnType<typeof setTimeout>>(undefined)
	const cancel = useCallback(() => clearTimeout(timer.current), [])
	useEffect(() => cancel, [cancel])

	// The same script opens every board, so it can be here before any of them is picked
	const manifest = useContext(UNSAFE_FrameworkContext)?.manifest
	useEffect(() => {
		const route = manifest?.routes[BOARD_ROUTE]
		if (!route || savesData()) return
		for (const href of [route.module, ...(route.imports ?? [])]) preloadModule(href, { as: 'script' })
	}, [manifest])

	const isOpening = useNavigation().state !== 'idle'
	return href => {
		const startIn = (ms: number) => {
			cancel()
			if (isOpening || savesData()) return
			const start = () => boardCache.prefetch(href, signal => fetchBoard(href, signal))
			if (ms === 0) start()
			else timer.current = setTimeout(start, ms)
		}
		return {
			onPointerEnter: e => {
				if (e.pointerType === 'mouse') startIn(HOVER_MS)
			},
			onPointerDown: e => {
				// Not for a click that opens a new tab or a menu
				if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey) return
				startIn(e.pointerType === 'touch' ? TOUCH_MS : 0)
			},
			onPointerLeave: cancel,
			onPointerCancel: cancel,
			// A press focuses the link too, and has already started
			onFocus: e => {
				if (e.target.matches(':focus-visible')) startIn(HOVER_MS)
			},
			onBlur: cancel,
			// The click loads it now, so a start still waiting would load it twice
			onClick: cancel,
		}
	}
}
