import { z } from 'zod'
import { normaliseLabelName } from './label-colors'
import { countedPoints, isEstimable, type EstimateRules } from './project-settings'
import { isWorkInProgress } from './story-position'
import type { StoryState, StoryType } from './tracker-db.server'

// What an import allows, so anything imported can still be edited
export const EPIC_NAME_MAX = 100
export const EPIC_DESCRIPTION_MAX = 200_000

/** An epic's name is its label's name, so it follows the label rules. */
export const epicNameArg = z.string().transform(normaliseLabelName).pipe(z.string().min(1).max(EPIC_NAME_MAX))
export const epicDescriptionArg = z.string().max(EPIC_DESCRIPTION_MAX)
/** 1 is the top of the panel; past the end means last. */
export const epicRankArg = z.number().int().min(1)

export interface EpicTotals {
	accepted: number
	/** Started, finished, delivered or rejected */
	inProgress: number
	/** The backlog and the icebox */
	unstarted: number
}

export interface EpicProgress {
	stories: EpicTotals
	points: EpicTotals
	/** Stories still to accept that could carry an estimate and don't */
	unestimated: number
}

export interface EpicSummary {
	id: string
	labelId: string
	name: string
	color: string
	description: string | null
	progress: EpicProgress
}

export interface EpicStory {
	type: StoryType
	state: StoryState
	points: number | null
}

const bucketOf = (state: StoryState): keyof EpicTotals =>
	state === 'accepted' ? 'accepted' : isWorkInProgress(state) ? 'inProgress' : 'unstarted'

/** Points follow the project's rules, so bugs and chores add none unless it estimates them. */
export function epicProgress(
	stories: ReadonlyArray<EpicStory>,
	rules: Pick<EstimateRules, 'estimateBugsAndChores'>,
): EpicProgress {
	const progress: EpicProgress = {
		stories: { accepted: 0, inProgress: 0, unstarted: 0 },
		points: { accepted: 0, inProgress: 0, unstarted: 0 },
		unestimated: 0,
	}
	for (const story of stories) {
		// Nobody is doing it, so it is no part of the epic's size
		if (story.state === 'closed') continue
		const bucket = bucketOf(story.state)
		progress.stories[bucket]++
		progress.points[bucket] += countedPoints(story, rules) ?? 0
		if (bucket !== 'accepted' && story.points === null && isEstimable(story.type, rules)) progress.unestimated++
	}
	return progress
}

export const totalOf = (totals: EpicTotals): number => totals.accepted + totals.inProgress + totals.unstarted

/** The bar's segments as fractions: of points, or of stories while nothing has any. */
export function progressShares(progress: EpicProgress): { accepted: number; inProgress: number } {
	const totals = totalOf(progress.points) > 0 ? progress.points : progress.stories
	const total = totalOf(totals)
	return total === 0
		? { accepted: 0, inProgress: 0 }
		: { accepted: totals.accepted / total, inProgress: totals.inProgress / total }
}

interface Placed {
	id: string
	position: number
}

// Where an epic goes to sit at `rank` (1 is the top) among the others, `spread` (0 to 1) of the way between its neighbours.
// When those tie or have no room left between them, `shifted` pushes the ones below down.
export function placeAtRank(others: ReadonlyArray<Placed>, rank: number, spread = 0.5): { position: number; shifted: Placed[] } {
	const index = Math.min(Math.max(rank - 1, 0), others.length)
	const prev = others[index - 1]?.position
	const next = others[index]?.position
	const low = prev ?? (next === undefined ? 0 : next - 2)
	const high = next ?? low + 2
	const between = low + (high - low) * spread
	if (between > low && between < high) return { position: between, shifted: [] }

	const position = low + 1
	const shifted: Placed[] = []
	let last = position
	for (const { id, position: current } of others.slice(index)) {
		if (current > last) break
		last++
		shifted.push({ id, position: last })
	}
	return { position, shifted }
}

/** The list with one item moved to `rank`, as the server will return it. */
export function moveToRank<T extends { id: string }>(items: readonly T[], id: string, rank: number): T[] {
	const item = items.find(i => i.id === id)
	if (!item) return [...items]
	const others = items.filter(i => i.id !== id)
	return [...others.slice(0, rank - 1), item, ...others.slice(rank - 1)]
}
