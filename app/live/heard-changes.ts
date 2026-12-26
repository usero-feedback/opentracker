import { MAX_NAMED_STORIES, type ChangedStories, type LiveMessage } from './messages'

/** What a board on screen still has to ask for, and the change it is up to once it has the answer. */
export type Owed = { stories: string[]; upTo: number } | 'everything' | null

interface Numbered {
	lastChange?: number
	iteration?: number
}

type Heard = Partial<Pick<LiveMessage, 'n' | 'at' | 'stories'>>

/** The longest a mistake in a patched board can last. */
export const FULL_LOAD_EVERY_MS = 15 * 60_000
/** How long after a board started loading the message of a change it already has can still come */
const ECHO_WITHIN_MS = 10_000
/** Far more than one answer may name, and a tab can stay open for weeks */
const NUMBERS_KEPT = 1_000

/** A moment on two clocks: the date can be set back, and the running one may stop while the computer sleeps. */
export interface Moment {
	date: number
	running: number
}
const thisMoment = (): Moment => ({ date: Date.now(), running: performance.now() })
/** The longer of what the two say has passed. */
const timeSince = (then: Moment, now: Moment): number => Math.max(now.date - then.date, now.running - then.running)

/** What had been heard when a board's full load started. */
interface FullLoad {
	resets: number
	newest: number
	numbered: number
	at: Moment
}

/**
 * What a tab has heard about its project. Each board says itself, in lastChange, which change it is up to; this says what it lacks.
 * Anything out of the ordinary is owed as everything, so a full load: docs/PERFORMANCE.md, "Live updates".
 */
export class HeardChanges {
	private heard = new Map<number, Pick<Heard, 'at' | 'stories'>>()
	private newest = 0
	/** How often something happened that only a full load puts right */
	private resets = 0
	/** Messages with a number, and everything that happened */
	private numbered = 0
	private events = 0
	private loads = new WeakMap<object, FullLoad>()
	private patched = new WeakSet<object>()
	private iteration: number | undefined
	/** What `events` was when only time had made a full load due */
	private check: number | null = null
	/** The page's first board, which came with the page */
	private readonly first: FullLoad

	constructor(now = thisMoment()) {
		this.first = { resets: 0, newest: 0, numbered: 0, at: now }
	}

	/** `shown` is the board on screen. */
	hear(message: Heard, shown: object & Numbered = {}, now = thisMoment()): void {
		const { n, at, stories } = message
		this.events++
		// A bulk change even when the board says it has it: the project itself is read beside the number, not after it
		if (n === undefined || stories === undefined) this.resets++
		if (n === undefined) return
		if (this.isFromLowerDown(n, message, shown, now)) this.resets++
		this.numbered++
		this.newest = Math.max(this.newest, n)
		this.heard.set(n, { at, stories })
		this.heard.delete(n - NUMBERS_KEPT)
	}

	/** Whether this number may be new since the count went back, as when the database is restored, and so not say what it seems to. */
	private isFromLowerDown(n: number, { at }: Heard, shown: object & Numbered, now: Moment): boolean {
		const { lastChange = 0 } = shown
		// Or it only came late: nothing tells the two apart, and only a full load is right for both
		if (n < lastChange) return true
		// The same number at another time is another change
		const known = this.heard.get(n)
		if (known) return known.at !== at
		// The board's own number is the echo of a change it loaded with, but only just after it loaded
		return n === lastChange && timeSince(this.loadOf(shown).at, now) > ECHO_WITHIN_MS
	}

	/** Something may have been missed that no number will show, or this tab saved something itself. */
	missed(): void {
		this.events++
		this.resets++
	}

	/** Whether this board came in the page's own HTML, and not from a load since. */
	cameWithPage(board: object): boolean {
		return !this.loads.has(board)
	}

	/** Call as a full load starts, and what this returns with the board it brings. */
	startLoad(now = thisMoment()): (board: object & Numbered) => void {
		const { resets, newest, numbered } = this
		return board => {
			this.loads.set(board, { resets, newest, numbered, at: now })
			// The count went back, as when the database is restored. What was heard means nothing now, so once more in full
			if (board.lastChange !== undefined && board.lastChange < newest) {
				this.heard.clear()
				this.newest = 0
				this.missed()
			}
		}
	}

	owedBy(board: object & Numbered): Owed {
		const load = this.loadOf(board)
		if (load.resets < this.resets) return 'everything'
		const { lastChange } = board
		// From a server that doesn't number them
		if (lastChange === undefined) return this.numbered > load.numbered ? 'everything' : null
		if (this.newest <= lastChange) return null
		const stories = new Set<string>()
		for (let n = lastChange + 1; n <= this.newest; n++) {
			const named: ChangedStories = this.heard.get(n)?.stories ?? 'everything'
			if (named === 'everything') return named
			for (const id of named) stories.add(id)
			if (stories.size > MAX_NAMED_STORIES) return 'everything'
		}
		return { stories: [...stories], upTo: this.newest }
	}

	/** The board `merged` made out of `before` and the answer to what that one owed. */
	caughtUp<Board extends object>(before: object, merged: Board, upTo: number): Board & { lastChange: number } {
		const board = { ...merged, lastChange: upTo }
		this.loads.set(board, this.loadOf(before))
		this.patched.add(board)
		return board
	}

	/** Whether this board was made from an earlier one, so its epics still have that one's progress. */
	isPatched(board: object): boolean {
		return this.patched.has(board)
	}

	/** Call every so often: whether time alone now makes this board owe a full load. */
	isDue(board: object & Numbered, iterationNow: number, now = thisMoment()): boolean {
		if (this.owedBy(board) === 'everything') return false
		const hasTurned = iterationNow !== (this.iteration ?? board.iteration ?? iterationNow)
		this.iteration = iterationNow
		const { at } = this.loadOf(board)
		const isStale = now.date < at.date || timeSince(at, now) >= FULL_LOAD_EVERY_MS
		if (!hasTurned && !isStale) return false
		this.missed()
		if (!hasTurned) this.check = this.events
		return true
	}

	/** Something for the full load that time made due, the same as long as nothing else has happened; null for any other load. */
	quietCheck(): number | null {
		return this.check === this.events ? this.check : null
	}

	private loadOf(board: object): FullLoad {
		return this.loads.get(board) ?? this.first
	}
}

/** What has been heard of each project on screen. Only ever filled in the browser. */
export class HeardByProject {
	private projects = new Map<string, HeardChanges>()

	of(projectId: string): HeardChanges {
		const known = this.projects.get(projectId)
		if (known) return known
		const heard = new HeardChanges()
		this.projects.set(projectId, heard)
		return heard
	}

	leave(projectId: string): void {
		this.projects.delete(projectId)
	}
}

export const heardByProject = new HeardByProject()
