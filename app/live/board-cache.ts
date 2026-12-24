import { isRouteErrorResponse } from 'react-router'
import type { TrackerLoaderData } from '~/components/tracker/types'
import { reconnectDelay } from './messages'

/** A failure that may pass: the network or a server error, not "log in" or "this board isn't yours". */
export function isPassing(error: unknown): boolean {
	if (error instanceof Response) return false
	return !isRouteErrorResponse(error) || error.status >= 500 || error.status === 429
}

/** How long a board loaded before its click may wait for it */
const EARLY_MS = 5_000

interface EarlyBoard<T> {
	href: string
	board: Promise<T | null>
	landedAt: number | null
	stop: AbortController
}

/** The board on screen, so a reload that fails can keep it, and one loading before its click. Only ever used in the browser. */
export class BoardCache<T extends object> {
	/** Loads started so far */
	loads = 0
	private shown: { projectId: string; board: T } | null = null
	private failures = 0
	private retryAt = 0
	private early: EarlyBoard<T> | null = null
	private openedEarly = new WeakSet<T>()

	/** Loads a board that looks about to open, one at a time. A failure is silent: the click then loads as usual. */
	prefetch(href: string, fetchBoard: (signal: AbortSignal) => Promise<T | null>): void {
		if (this.early?.href === href && isFresh(this.early)) return
		this.early?.stop.abort()
		const stop = new AbortController()
		const early: EarlyBoard<T> = {
			href,
			stop,
			landedAt: null,
			board: fetchBoard(stop.signal).then(
				board => {
					early.landedAt = Date.now()
					// Nothing came: the next hover may try again
					if (board === null && this.early === early) this.early = null
					return board
				},
				() => {
					if (this.early === early) this.early = null
					return null
				},
			),
		}
		this.early = early
	}

	/** The board already loading for this address, once and only while it is fresh. */
	async takeEarly(href: string): Promise<T | null> {
		const early = this.early
		this.early = null
		if (early === null) return null
		if (early.href !== href || !isFresh(early)) {
			early.stop.abort()
			return null
		}
		const board = await early.board
		if (board !== null) this.openedEarly.add(board)
		return board
	}

	/** Whether this board was read before its click, so a change since then may be missing from it. */
	wasEarly(board: T): boolean {
		return this.openedEarly.has(board)
	}

	show(projectId: string, board: T): void {
		this.shown = { projectId, board }
	}

	leave(): void {
		this.shown = null
		this.failures = 0
		this.retryAt = 0
	}

	current(projectId: string | undefined): T | null {
		return this.shown?.projectId === projectId ? (this.shown?.board ?? null) : null
	}

	/** Loads the board, or hands back the same one when the load fails and there is one to keep. */
	async load(projectId: string | undefined, signal: AbortSignal, fetchBoard: () => Promise<T>): Promise<T> {
		this.loads++
		try {
			const board = await fetchBoard()
			this.failures = 0
			this.retryAt = 0
			return board
		} catch (error) {
			const kept = this.current(projectId)
			if (kept === null || signal.aborted || !isPassing(error)) throw error
			this.retryAt = Date.now() + reconnectDelay(this.failures++)
			return kept
		}
	}

	/** How long a failed reload should wait before the next try. */
	retryIn(now = Date.now()): number {
		return Math.max(0, this.retryAt - now)
	}

	/** Back online: no reason to sit out the rest of the wait. */
	retryNow(): void {
		this.retryAt = 0
	}
}

const isFresh = ({ landedAt }: EarlyBoard<unknown>): boolean => landedAt === null || Date.now() - landedAt < EARLY_MS

export const boardCache = new BoardCache<TrackerLoaderData>()
