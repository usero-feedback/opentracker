import type { TrackerLoaderData } from '~/components/tracker/types'
import { driftBetween, reportDrift } from './board-drift'
import type { StoryDescription } from './descriptions'
import { fetchChanges } from './fetch-changes'
import type { HeardChanges } from './heard-changes'
import { canPatch, mergeBoard } from './merge-board'

// A change can be on the fresh board before its message is out
const SETTLE_MS = 10_000

interface Loading {
	projectId: string
	search: string
	signal: AbortSignal
	heard: HeardChanges
	/** The board on screen, if this project's is */
	shown: TrackerLoaderData | null
	loadFully: () => Promise<TrackerLoaderData>
	keepDescriptions: (descriptions: StoryDescription[]) => void
}

/** The board with the stories others changed put in, when that is all it lacks. Any doubt, and it is loaded in full. */
export async function loadBoard(loading: Loading): Promise<TrackerLoaderData> {
	const { signal, heard, shown, loadFully } = loading
	const patched = shown && (await patch(loading, shown))
	if (patched) return patched
	// Cancelled meanwhile, and nobody waits for the full load
	signal.throwIfAborted()

	const check = heard.quietCheck()
	const hasLoaded = heard.startLoad()
	const board = await loadFully()
	hasLoaded(board)
	if (shown && check !== null && check === heard.quietCheck() && heard.isPatched(shown)) checkDrift(loading, shown, board, check)
	return board
}

async function patch({ projectId, search, signal, heard, keepDescriptions }: Loading, shown: TrackerLoaderData) {
	const owed = heard.owedBy(shown)
	if (owed === null || owed === 'everything' || !canPatch(shown, search)) return null
	const changes = await fetchChanges(projectId, search, owed.stories, signal)
	const merged = changes && mergeBoard(shown, changes, search)
	if (!merged) return null
	// Before the cards draw, or each would ask for its own
	keepDescriptions(changes.descriptions)
	return heard.caughtUp(shown, merged, owed.upTo)
}

function checkDrift(
	{ projectId, search, heard }: Loading,
	patched: TrackerLoaderData,
	fresh: TrackerLoaderData,
	check: number,
): void {
	// The server takes reports from the team alone
	if (fresh.access === 'public') return
	const drift = driftBetween(patched, fresh, search)
	if (!drift) return
	setTimeout(() => {
		if (heard.quietCheck() === check) reportDrift(projectId, drift)
	}, SETTLE_MS)
}
