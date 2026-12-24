import { useCallback, useContext, useEffect, useRef, type FocusEvent, type PointerEvent } from 'react'
import { preloadModule } from 'react-dom'
import { UNSAFE_FrameworkContext, useNavigation } from 'react-router'
import { earlyBoards } from '~/live/early-boards'
import { BOARD_ROUTE, fetchBoard } from '~/live/fetch-board'

// Long enough that a pointer crossing the page starts nothing
const HOVER_MS = 100

function savesData(): boolean {
	const connection: unknown = 'connection' in navigator ? navigator.connection : null
	return typeof connection === 'object' && connection !== null && 'saveData' in connection && connection.saveData === true
}

interface BoardIntent {
	onPointerEnter: (e: PointerEvent) => void
	onPointerDown: (e: PointerEvent) => void
	onPointerLeave: () => void
	onFocus: (e: FocusEvent) => void
	onBlur: () => void
	onClick: () => void
}

/**
 * Handlers for a link into a board, or what holds one: the board starts loading on hover, focus or press.
 * Not on touch, where a finger landing on a card is mostly scrolling.
 */
export function useBoardPrefetch(): (projectId: string) => BoardIntent {
	const timer = useRef<ReturnType<typeof setTimeout>>(undefined)
	const cancel = useCallback(() => clearTimeout(timer.current), [])
	useEffect(() => cancel, [cancel])

	// Not <PrefetchPageLinks>: it also runs the script, and reloads this page, again and again, if that fails
	const manifest = useContext(UNSAFE_FrameworkContext)?.manifest
	useEffect(() => {
		const route = manifest?.routes[BOARD_ROUTE]
		if (!route || savesData()) return
		for (const href of [route.module, ...(route.imports ?? [])]) preloadModule(href, { as: 'script' })
	}, [manifest])

	const isOpening = useNavigation().state !== 'idle'
	return projectId => {
		const path = `/tracker/${projectId}`
		const start = () => {
			cancel()
			if (!isOpening && !savesData()) earlyBoards.prefetch(path, signal => fetchBoard(path, signal))
		}
		const startSoon = () => {
			cancel()
			timer.current = setTimeout(start, HOVER_MS)
		}
		return {
			onPointerEnter: e => {
				if (e.pointerType === 'mouse') startSoon()
			},
			onPointerDown: e => {
				// Not for a click that opens a new tab or a menu
				if (e.pointerType === 'mouse' && e.button === 0 && !e.metaKey && !e.ctrlKey && !e.shiftKey) start()
			},
			onPointerLeave: cancel,
			// A press focuses the link too, and has already started
			onFocus: e => {
				if (e.target.matches(':focus-visible')) startSoon()
			},
			onBlur: cancel,
			// The click loads it now, so a start still waiting would load it twice
			onClick: cancel,
		}
	}
}
