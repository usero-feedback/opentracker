import { useCallback, useEffect, useRef, type FocusEvent, type PointerEvent } from 'react'
import { useNavigation } from 'react-router'
import { earlyBoards } from '~/live/early-boards'
import { BOARD_ROUTE, fetchBoard } from '~/live/fetch-board'
import { savesData } from '~/utils/saves-data'
import { usePreloadedRoute } from './use-preloaded-route'

// Long enough that a pointer crossing the page starts nothing
const HOVER_MS = 100

const mayLoadAhead = () => !savesData()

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

	usePreloadedRoute(BOARD_ROUTE, mayLoadAhead)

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
