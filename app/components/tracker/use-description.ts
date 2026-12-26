import { createContext, useContext, useEffect, useMemo, useSyncExternalStore, type RefObject } from 'react'
import { Descriptions, fetchDescriptions, openDescriptions, type StoryDescription, type Wanted } from '~/live/descriptions'
import { savesData } from '~/utils/saves-data'
import type { Story } from './types'

export interface BoardDescriptions {
	store: Descriptions
	/** The open story's, which comes with the board, so the two never disagree */
	opened: StoryDescription | null
	/** Loads a card's description once it is on screen; null where cards don't open */
	watch: ((card: Element, story: Wanted) => () => void) | null
}

const DescriptionsContext = createContext<BoardDescriptions>({
	store: new Descriptions(async () => []),
	opened: null,
	watch: null,
})

export const DescriptionsProvider = DescriptionsContext.Provider

/** The version of its description that a story on the board has. */
export const wantedOf = ({ id, updatedAt }: Pick<Story, 'id' | 'updatedAt'>): Wanted => ({ id, version: updatedAt.getTime() })

function cardWatcher(store: Descriptions): NonNullable<BoardDescriptions['watch']> {
	const cards = new Map<Element, Wanted>()
	let observer: IntersectionObserver | undefined
	return (card, story) => {
		observer ??= new IntersectionObserver(entries => {
			for (const { target, isIntersecting } of entries) {
				const seen = cards.get(target)
				if (seen && isIntersecting) store.want(seen)
			}
		})
		const watching = observer
		cards.set(card, story)
		// Says at once whether it is on screen, so a story that changes there is asked for again
		watching.observe(card)
		return () => {
			cards.delete(card)
			watching.unobserve(card)
		}
	}
}

/** The board's descriptions, for BoardDataProvider. They go with the board. */
export function useBoardDescriptions(projectId: string, opened: StoryDescription | null): BoardDescriptions {
	const store = useMemo(() => new Descriptions(ids => fetchDescriptions(projectId, ids)), [projectId])
	const watch = useMemo(() => cardWatcher(store), [store])
	useEffect(() => {
		if (opened) store.keep(opened)
	}, [store, opened])
	useEffect(() => {
		openDescriptions.set(projectId, store)
		return () => {
			store.stop()
			if (openDescriptions.get(projectId) === store) openDescriptions.delete(projectId)
		}
	}, [projectId, store])
	return useMemo(() => ({ store, opened, watch }), [store, opened, watch])
}

/**
 * Loads a card's description when it comes on screen; call what it returns when the card is pointed at or focused.
 * Not while the story is open: that asks for itself, and says so when it fails.
 */
export function useDescriptionInView(story: Story, card: RefObject<Element | null>, isOpen: boolean): () => void {
	const { store, watch } = useContext(DescriptionsContext)
	const { id, version } = wantedOf(story)
	// A story still being created isn't on the server yet
	const isOff = watch === null || isOpen || story.number === 0
	useEffect(() => {
		if (isOff || !card.current || savesData()) return
		return watch(card.current, { id, version })
	}, [isOff, watch, card, id, version])
	return () => {
		if (!isOff && !savesData()) store.want({ id, version })
	}
}

export interface LoadedDescription {
	/** The newest text loaded; undefined when none has been */
	loaded: StoryDescription | undefined
	/** That text is this version of the story's, so it may be shown and edited */
	isCurrent: boolean
	failed: boolean
	retry: () => void
}

/** The open story's description, asked for at once unless it is already here. */
export function useDescription(story: Story): LoadedDescription {
	const { store, opened } = useContext(DescriptionsContext)
	const { id, version } = wantedOf(story)
	const read = () => store.get(id)
	const kept = useSyncExternalStore(store.subscribe, read, read)
	const hasFailed = () => store.hasFailed(id)
	const failed = useSyncExternalStore(store.subscribe, hasFailed, hasFailed)
	const loaded = opened?.id === id && opened.version >= version ? opened : kept
	const isCurrent = loaded !== undefined && loaded.version >= version
	useEffect(() => {
		if (!isCurrent) void store.load({ id, version })
	}, [store, isCurrent, id, version])
	useEffect(() => () => store.forgetFailure(id), [store, id])
	return { loaded, isCurrent, failed: failed && !isCurrent, retry: () => void store.load({ id, version }) }
}

/** Reads what has loaded of these stories' descriptions, asking for the rest; null until one is here. */
export function useDescriptionsOf(stories: readonly Story[]): (story: Story) => string | null {
	const { store } = useContext(DescriptionsContext)
	const revision = () => store.revision
	useSyncExternalStore(store.subscribe, revision, revision)
	useEffect(() => {
		if (savesData()) return
		for (const story of stories) store.want(wantedOf(story))
	}, [store, stories])
	return story => (store.isCurrent(wantedOf(story)) ? (store.get(story.id)?.text ?? null) : null)
}
