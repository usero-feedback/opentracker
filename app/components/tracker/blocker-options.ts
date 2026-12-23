import { allBlockers, MAX_BLOCKERS, waitChain, waitsOf, type SentBlockers, type StoryBlocker } from '~/utils/blockers'

/** The most stories listed at once; typing narrows the rest */
const MAX_LISTED = 50

type PickableStory = StoryBlocker & SentBlockers

export type BlockerOption =
	/** No text removes the note */
	| { kind: 'note'; text: string }
	| {
			kind: 'story'
			story: StoryBlocker
			isPicked: boolean
			/** Why it can't be picked: it already waits for this one, or this one has as many as it can */
			refusal: 'waits' | 'full' | null
	  }

// 12, #12 or TR-12, or the start of one
const NUMBER = /^(?:tr-|#)?(\d*)$/i

/** What someone typed as a story's number, which is never a note; null for words. */
export const typedNumber = (query: string): string | null => NUMBER.exec(query.trim())?.[1] ?? null

function findStories(stories: readonly PickableStory[], query: string): readonly PickableStory[] {
	const text = query.trim().toLowerCase()
	const digits = typedNumber(text)
	const words = text.split(/\s+/)
	const inTitle = (s: PickableStory) => words.every(word => s.title.toLowerCase().includes(word))
	if (digits === null) return stories.filter(inTitle)
	if (digits === '') return stories
	const byNumber = new Set(stories.filter(s => String(s.number).startsWith(digits)).sort((a, b) => a.number - b.number))
	return [...byNumber, ...stories.filter(s => !byNumber.has(s) && inTitle(s))]
}

export const optionId = (option: BlockerOption) => (option.kind === 'note' ? 'note' : option.story.id)

/** The stories that match what is typed, then the same text as a note. While editing a note, whatever is typed is the note. */
export function blockerOptions({
	query,
	stories,
	storyId,
	blockers,
	editingNote,
}: {
	query: string
	/** The board's open stories, in the order to list them */
	stories: readonly PickableStory[]
	storyId: string
	blockers: readonly StoryBlocker[]
	editingNote: boolean
}): BlockerOption[] {
	const text = query.trim()
	if (editingNote) return [{ kind: 'note', text }]
	const waits = waitsOf(stories.flatMap(s => allBlockers(s).map(b => [s.id, b.id] as const)))
	// A story still being created has no number yet
	const others = stories.filter(s => s.id !== storyId && s.number !== 0)
	const found = findStories(others, query)
		.slice(0, MAX_LISTED)
		.map(({ id, number, title, state }): BlockerOption => {
			const isPicked = blockers.some(b => b.id === id)
			const refusal = isPicked
				? null
				: waitChain(waits, id, storyId) !== null
					? 'waits'
					: blockers.length >= MAX_BLOCKERS
						? 'full'
						: null
			return { kind: 'story', story: { id, number, title, state }, isPicked, refusal }
		})
	return typedNumber(query) === null ? [...found, { kind: 'note', text }] : found
}
