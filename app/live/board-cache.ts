import { isRouteErrorResponse } from 'react-router'
import type { TrackerLoaderData } from '~/components/tracker/types'
import { reconnectDelay } from './messages'

/** A failure that may pass: the network or a server error, not "log in" or "this board isn't yours". */
export function isPassing(error: unknown): boolean {
	if (error instanceof Response) return false
	return !isRouteErrorResponse(error) || error.status >= 500 || error.status === 429
}

/** The board on screen, so a reload that fails can keep it. Only ever used in the browser. */
export class BoardCache<T> {
	/** Loads started so far */
	loads = 0
	private shown: { projectId: string; board: T } | null = null
	private latest: { order: number; href: string | undefined; board: T } | null = null
	private failures = 0
	private retryAt = 0

	show(projectId: string, board: T): void {
		this.shown = { projectId, board }
	}

	leave(): void {
		this.shown = null
		this.latest = null
		this.failures = 0
		this.retryAt = 0
	}

	current(projectId: string | undefined): T | null {
		return this.shown?.projectId === projectId ? (this.shown?.board ?? null) : null
	}

	/**
	 * Loads the board, or hands back the same one when the load fails and there is one to keep.
	 * A load overtaken by a later one for the same address gives that one's board: its own may be from before a save.
	 */
	async load(projectId: string | undefined, signal: AbortSignal, fetchBoard: () => Promise<T>, href = projectId): Promise<T> {
		const order = ++this.loads
		try {
			const board = await fetchBoard()
			this.failures = 0
			this.retryAt = 0
			if (this.latest !== null && this.latest.order > order) return this.latest.href === href ? this.latest.board : board
			this.latest = { order, href, board }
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

export const boardCache = new BoardCache<TrackerLoaderData>()
