import type { TrackerLoaderData } from '~/components/tracker/types'

/** How long after it was asked for a board may still open */
const EARLY_MS = 5_000

interface EarlyBoard<T> {
	path: string
	/** Who was signed in when it was asked for */
	person: string | null
	startedAt: number
	board: Promise<T | null>
	stop: AbortController
}

const isFresh = ({ startedAt }: EarlyBoard<unknown>): boolean => Date.now() - startedAt < EARLY_MS

/** A board loading before its click, one at a time. Only ever used in the browser. */
export class EarlyBoards<T extends object> {
	private early: EarlyBoard<T> | null = null
	private person: string | null = null
	private opened = new WeakSet<T>()

	/** A failure is silent: the click then loads as usual. */
	prefetch(path: string, fetchBoard: (signal: AbortSignal) => Promise<T | null>): void {
		if (this.early?.path === path && isFresh(this.early)) return
		this.drop()
		const stop = new AbortController()
		const early: EarlyBoard<T> = {
			path,
			person: this.person,
			startedAt: Date.now(),
			stop,
			board: fetchBoard(stop.signal)
				.catch(() => null)
				.then(board => {
					// Nothing came: the next hover may try again
					if (board === null && this.early === early) this.early = null
					return board
				}),
		}
		this.early = early
	}

	/** The board loading for this path, once and only while it is fresh. fit makes it the one the click asks for, or null. */
	async take(path: string, fit: (board: T) => T | null = board => board): Promise<T | null> {
		const early = this.early
		if (early === null) return null
		if (early.path !== path || !isFresh(early)) {
			this.drop()
			return null
		}
		this.early = null
		const board = await early.board
		if (board === null || early.person !== this.person) return null
		const fitted = fit(board)
		if (fitted !== null) this.opened.add(fitted)
		return fitted
	}

	/** Whether this board was read before its click, so a change since then may be missing from it. */
	wasEarly(board: T): boolean {
		return this.opened.has(board)
	}

	/** Nobody opens a board that someone else asked for. */
	signedInAs(person: string | null): void {
		if (person !== this.person) this.changePerson(person)
	}

	/** Also drops what was asked for while logging out, when the session still stood. */
	signedOut(): void {
		this.changePerson(null)
	}

	private changePerson(person: string | null): void {
		this.person = person
		this.drop()
	}

	private drop(): void {
		this.early?.stop.abort()
		this.early = null
	}
}

export const earlyBoards = new EarlyBoards<TrackerLoaderData>()
