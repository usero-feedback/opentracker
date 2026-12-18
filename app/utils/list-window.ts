// Cards rendered per long list before a "Show more"; thousands of sortable cards hang the browser
export const LIST_WINDOW = 200

/** The first `limit` cards, then any past the cut to show anyway, so a new card never lands hidden. */
export function windowList<S>(
	items: readonly S[],
	limit: number,
	keep: (item: S) => boolean,
): { shown: S[]; kept: S[]; hidden: number } {
	const past = items.slice(limit)
	const kept = past.filter(keep)
	return { shown: items.slice(0, limit), kept, hidden: past.length - kept.length }
}

interface IterationLike<S> {
	isCurrent: boolean
	stories: S[]
}

/** The current iteration whole, then up to `limit` more cards; the last iteration shown may be cut short. `keep` as above. */
export function windowIterations<S, T extends IterationLike<S>>(
	// The intersection is what lets S be inferred
	iterations: (T & IterationLike<S>)[],
	limit: number,
	isCollapsed: (iteration: T) => boolean,
	keep: (story: S) => boolean,
): { shown: T[]; kept: S[]; hidden: number } {
	const shown: T[] = []
	const kept: S[] = []
	let cards = 0
	let hidden = 0
	const cut = (stories: S[]) => {
		const keeping = stories.filter(keep)
		kept.push(...keeping)
		hidden += stories.length - keeping.length
	}
	for (const iteration of iterations) {
		const room = iteration.isCurrent ? iteration.stories.length : limit - cards
		if (!iteration.isCurrent && room <= 0) {
			cut(iteration.stories)
			continue
		}
		if (isCollapsed(iteration)) {
			shown.push(iteration)
			continue
		}
		const stories = iteration.stories.slice(0, room)
		shown.push(stories.length === iteration.stories.length ? iteration : { ...iteration, stories })
		if (!iteration.isCurrent) cards += stories.length
		cut(iteration.stories.slice(stories.length))
	}
	return { shown, kept, hidden }
}
