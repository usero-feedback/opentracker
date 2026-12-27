import type { BoardChanges, BoardReader, LinkedFields, Story, TrackerLoaderData } from '~/components/tracker/types'
import { readBoardUrl } from '~/utils/board-url'
import { namesStory } from '~/utils/story-link'
import { comparePosition } from '~/utils/story-position'

const NO_LINK: LinkedFields = { linkedNumber: null, openDescription: null, linkedStory: null, closedStory: null }

/** As the board loads them: newest first, those without an accept date last, and by number when imported together. */
function newestAcceptFirst(a: Story, b: Story): number {
	const byChange = b.updatedAt.getTime() - a.updatedAt.getTime() || b.number - a.number
	if (a.acceptedAt === null || b.acceptedAt === null) {
		if (a.acceptedAt !== b.acceptedAt) return a.acceptedAt === null ? 1 : -1
		return byChange
	}
	return b.acceptedAt.getTime() - a.acceptedAt.getTime() || byChange
}

/** The card without any blocker that has left the project; the same card when it had none. */
function withoutGone(story: Story, gone: ReadonlySet<string>): Story {
	const stays = ({ id }: { id: string }) => !gone.has(id)
	const { blockers = [], closedBlockers = [] } = story
	if (blockers.every(stays) && closedBlockers.every(stays)) return story
	const { blockers: _, closedBlockers: __, ...rest } = story
	const open = blockers.filter(stays)
	const closed = closedBlockers.filter(stays)
	if (closed.length > 0) return { ...rest, blockers: open, closedBlockers: closed }
	return open.length > 0 ? { ...rest, blockers: open } : rest
}

/** What the board at this address says of the story in ?story=; null when only the server can tell. */
function linkedIn(
	board: TrackerLoaderData,
	{ linked }: Pick<BoardChanges, 'linked'>,
	/** The stories the answer speaks for, and those of them that have left the project */
	{ replaced, gone }: Record<'replaced' | 'gone', ReadonlySet<string>>,
	lists: readonly Story[],
	link: ReturnType<typeof readBoardUrl>['story'],
): LinkedFields | null {
	if (link === null) return NO_LINK
	if (linked && lists.concat(linked.linkedStory ?? [], linked.closedStory ?? []).some(namesStory(link))) return linked
	const { openDescription = null, linkedStory, closedStory = null } = board
	const listed = lists.find(namesStory(link))
	if (listed) {
		// Opened since the board loaded: its card asks for the description
		return {
			...NO_LINK,
			linkedNumber: listed.number,
			openDescription: openDescription?.id === listed.id ? openDescription : null,
		}
	}
	const apart = linkedStory ?? closedStory
	// Changed, and the answer above says nothing of it: deleted, or in another project now
	if (apart === null || !namesStory(link)(apart) || replaced.has(apart.id)) return null
	return {
		linkedNumber: apart.number,
		openDescription,
		linkedStory: linkedStory && withoutGone(linkedStory, gone),
		closedStory: closedStory && withoutGone(closedStory, gone),
	}
}

/** Whether a board can be patched at this address: these views show accepted stories and progress that a board doesn't have. */
function isPatchable(search: string): boolean {
	const { view, epicId } = readBoardUrl(search)
	return view !== 'done' && view !== 'epics' && epicId === null
}

/** Whether it is worth asking what changed for this address, or a full load will be needed anyway. */
export function canPatch(board: TrackerLoaderData, search: string): boolean {
	const { story } = readBoardUrl(search)
	const { currentStories, iceboxStories, acceptedStories, linkedStory, closedStory } = board
	const cards = [...currentStories, ...iceboxStories, ...acceptedStories, linkedStory, closedStory]
	return isPatchable(search) && (story === null || cards.some(card => card && namesStory(story)(card)))
}

/** What the board says of the story open at this address; null with none open, in a view that isn't patched, or one it can't know. */
export function openStoryAt(board: TrackerLoaderData, search: string): LinkedFields | null {
	const { story } = readBoardUrl(search)
	if (story === null || !isPatchable(search)) return null
	const nothing = { replaced: new Set<string>(), gone: new Set<string>() }
	return linkedIn(
		board,
		{ linked: null },
		nothing,
		[...board.currentStories, ...board.iceboxStories, ...board.acceptedStories],
		story,
	)
}

/** Someone may have signed in or out in another tab, or been given another role. */
const isSameReader = ({ access, signedIn, me }: TrackerLoaderData, reader: BoardReader): boolean =>
	access === reader.access && signedIn === reader.signedIn && (me?.userId ?? null) === reader.userId

/**
 * The board after these changes, as a full load of this address would give it, but for the epics' progress, which it can't work out.
 * Null when only a full load will do. Lists are always new arrays, changed stories new objects, and every other story the same one:
 * the page tells by that what changed.
 */
export function mergeBoard(board: TrackerLoaderData, changes: BoardChanges, search: string): TrackerLoaderData | null {
	const { story: link } = readBoardUrl(search)
	if (!isPatchable(search) || !isSameReader(board, changes.reader) || changes.iteration !== board.iteration) return null

	const gone = new Set(changes.gone)
	const listed = [changes.currentStories, changes.iceboxStories, changes.acceptedStories]
	const replaced = new Set([...listed.flat().map(s => s.id), ...changes.unlisted, ...gone])
	const isIn = (list: readonly Story[], id: string) => list.some(s => s.id === id)
	// One it had as accepted no longer is, so velocity and Done counted it
	if (board.acceptedStories.some(({ id }) => replaced.has(id) && !isIn(changes.acceptedStories, id))) return null
	if (board.linkedStory && replaced.has(board.linkedStory.id) && !changes.unlisted.includes(board.linkedStory.id)) return null

	const merged = (before: readonly Story[], now: readonly Story[], order: (a: Story, b: Story) => number) =>
		[...before.filter(s => !replaced.has(s.id)).map(s => withoutGone(s, gone)), ...now].sort(order)
	const currentStories = merged(board.currentStories, changes.currentStories, comparePosition)
	const iceboxStories = merged(board.iceboxStories, changes.iceboxStories, comparePosition)
	const acceptedStories = merged(board.acceptedStories, changes.acceptedStories, newestAcceptFirst)

	const linked = linkedIn(board, changes, { replaced, gone }, [...currentStories, ...iceboxStories, ...acceptedStories], link)
	if (linked === null) return null
	const { doneCount = board.stats.doneCount, ...velocities } = changes.totals ?? {}
	return {
		...board,
		...linked,
		missingStory: null,
		currentStories,
		iceboxStories,
		acceptedStories,
		// Left from another view, and loaded again when it opens
		doneStories: null,
		doneWindow: null,
		epicAccepted: null,
		labels: changes.labels,
		stats: { currentCount: currentStories.length, iceboxCount: iceboxStories.length, doneCount },
		project: { ...board.project, ...velocities },
	}
}
