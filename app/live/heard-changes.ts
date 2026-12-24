import { MAX_NAMED_STORIES, type ChangedStories, type LiveMessage } from './messages'

/** What a board on screen still has to ask for, and the change it is up to once it has the answer. */
export type Owed = { stories: string[]; upTo: number } | 'everything' | null

interface Numbered {
	lastChange?: number
}

/**
 * What a tab has heard about its project. Each board says itself, in lastChange, which change it is up to; this says what it lacks.
 * Anything out of the ordinary is owed as everything, so a full load. No page uses it yet: docs/PERFORMANCE.md, "Live updates".
 */
export class HeardChanges {
	private heard = new Map<number, readonly string[]>()
	private newest = 0
	/** How often something happened that only a full load puts right */
	private resets = 0
	/** What `resets` was when each board's full load started; 0 for the page's first */
	private loadedAt = new WeakMap<object, number>()

	hear({ n, stories }: Pick<LiveMessage, 'n' | 'stories'>): void {
		// A bulk change even when the board says it has it: the project itself is read beside the number, not after it
		if (n === undefined || stories === undefined) this.resets++
		if (n === undefined) return
		this.newest = Math.max(this.newest, n)
		if (stories) this.heard.set(n, stories)
	}

	/** Something may have been missed that no number will show. */
	missed(): void {
		this.resets++
	}

	/** Call as a full load starts, and what this returns with the board it brings. */
	startLoad(): (board: object) => void {
		const { resets } = this
		return board => void this.loadedAt.set(board, resets)
	}

	owedBy(board: Numbered): Owed {
		if ((this.loadedAt.get(board) ?? 0) < this.resets) return 'everything'
		const { lastChange } = board
		// From a server that doesn't number them
		if (lastChange === undefined) return this.newest > 0 ? 'everything' : null
		if (this.newest <= lastChange) return null
		const stories = new Set<string>()
		for (let n = lastChange + 1; n <= this.newest; n++) {
			const named: ChangedStories = this.heard.get(n) ?? 'everything'
			if (named === 'everything') return named
			for (const id of named) stories.add(id)
			if (stories.size > MAX_NAMED_STORIES) return 'everything'
		}
		return { stories: [...stories], upTo: this.newest }
	}

	/** The board `merged` made out of `before` and the answer to what that one owed. */
	caughtUp<Board extends object>(before: object, merged: Board, upTo: number): Board & { lastChange: number } {
		const board = { ...merged, lastChange: upTo }
		this.loadedAt.set(board, this.loadedAt.get(before) ?? 0)
		return board
	}
}
