import { z } from 'zod'
import type { BoardChanges } from '~/components/tracker/types'
import { fetchRouteData } from './fetch-board'

const CHANGES_ROUTE = 'routes/tracker.$projectId_.changed'
// A full load takes over then, so a request that hangs can't hold the board back
const GIVE_UP_MS = 10_000

// What merging and drawing count on. Only checked: the answer itself is what gets merged
const Card = z.object({
	id: z.string(),
	number: z.number(),
	title: z.string(),
	type: z.string(),
	state: z.string(),
	position: z.number(),
	points: z.number().nullable(),
	labels: z.array(z.object({ id: z.string(), name: z.string() })),
	owners: z.array(z.object({ initials: z.string() })),
	commentCount: z.number(),
	acceptedAt: z.date().nullable(),
	startedAt: z.date().nullable(),
	createdAt: z.date(),
	updatedAt: z.date(),
})
const Description = z.object({ id: z.string(), version: z.number(), text: z.string() })
const Changes = z.object({
	currentStories: z.array(Card),
	iceboxStories: z.array(Card),
	acceptedStories: z.array(Card),
	unlisted: z.array(z.string()),
	gone: z.array(z.string()),
	descriptions: z.array(Description),
	labels: z.array(z.object({ id: z.string(), name: z.string() })),
	totals: z
		.object({ velocity: z.number(), computedVelocity: z.number(), measured: z.boolean(), doneCount: z.number() })
		.nullable(),
	linked: z
		.object({
			linkedNumber: z.number().nullable(),
			openDescription: Description.nullable(),
			linkedStory: Card.nullable(),
			closedStory: Card.nullable(),
		})
		.nullable(),
	reader: z.object({ access: z.string(), userId: z.string().nullable(), signedIn: z.boolean() }),
	iteration: z.number(),
})

const isChanges = (answer: unknown): answer is BoardChanges => Changes.safeParse(answer).success

/** The answer if it is whole, and speaks for each story asked about: one it leaves out would stay on the board as it was. */
export function wholeAnswer(answer: unknown, ids: readonly string[]): BoardChanges | null {
	if (!isChanges(answer)) return null
	const { currentStories, iceboxStories, acceptedStories, unlisted, gone } = answer
	const named = new Set([...[...currentStories, ...iceboxStories, ...acceptedStories].map(s => s.id), ...unlisted, ...gone])
	return ids.every(id => named.has(id)) ? answer : null
}

/** These stories as the board at this address would have them now; null for anything short of a whole answer. Never throws. */
export async function fetchChanges(
	projectId: string,
	search: string,
	ids: readonly string[],
	signal: AbortSignal,
): Promise<BoardChanges | null> {
	const query = new URLSearchParams(ids.map(id => ['id', id]))
	const story = new URLSearchParams(search).get('story')
	if (story !== null) query.set('story', story)
	const stop = new AbortController()
	const abort = () => stop.abort()
	const timer = setTimeout(abort, GIVE_UP_MS)
	signal.addEventListener('abort', abort)
	try {
		return wholeAnswer(await fetchRouteData(`/tracker/${projectId}/changed?${query}`, CHANGES_ROUTE, stop.signal), ids)
	} catch {
		return null
	} finally {
		clearTimeout(timer)
		signal.removeEventListener('abort', abort)
	}
}
