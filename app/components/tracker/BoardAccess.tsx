import { createContext, useContext, type ReactNode } from 'react'
import type { BoardPerson, StoryOwner } from '~/utils/owners'
import { POINT_SCALES } from '~/utils/project-settings'
import { DescriptionsProvider, type BoardDescriptions } from './use-description'
import type { Story } from './types'

export interface BoardViewer {
	readOnly: boolean
	signedIn: boolean
	/** A member of the project in any role, not the public */
	onTeam: boolean
	/** The project's point scale */
	pointValues: readonly number[]
	estimateBugsAndChores: boolean
	/** The labels that are epics */
	epicLabelIds: ReadonlySet<string>
}

const BoardViewerContext = createContext<BoardViewer>({
	readOnly: false,
	signedIn: true,
	onTeam: true,
	pointValues: POINT_SCALES.powers,
	estimateBugsAndChores: false,
	epicLabelIds: new Set(),
})

export const BoardViewerProvider = BoardViewerContext.Provider

export interface BoardPeople {
	/** Empty for viewers and the public */
	people: BoardPerson[]
	me: StoryOwner | null
}

const BoardPeopleContext = createContext<BoardPeople>({ people: [], me: null })

export const BoardPeopleProvider = BoardPeopleContext.Provider

export function useBoardPeople(): BoardPeople {
	return useContext(BoardPeopleContext)
}

export interface BoardStories {
	/** Everything not accepted, in board order */
	open: readonly Story[]
	/** Shows a story where it lives on the board; null away from one */
	openStory: ((story: { number: number; state: string }) => void) | null
}

const BoardStoriesContext = createContext<BoardStories>({ open: [], openStory: null })

/** The people and stories a card's pickers choose from, and the descriptions loaded so far. */
export function BoardDataProvider({
	people,
	stories,
	descriptions,
	loadedAt,
	children,
}: {
	people: BoardPeople
	stories: BoardStories
	descriptions: BoardDescriptions
	loadedAt: Date | null
	children: ReactNode
}) {
	return (
		<BoardPeopleProvider value={people}>
			<BoardStoriesContext.Provider value={stories}>
				<LoadedAtProvider value={loadedAt}>
					<DescriptionsProvider value={descriptions}>{children}</DescriptionsProvider>
				</LoadedAtProvider>
			</BoardStoriesContext.Provider>
		</BoardPeopleProvider>
	)
}

export function useBoardStories(): BoardStories {
	return useContext(BoardStoriesContext)
}

/** When the server loaded the page, so ages on cards read the same there and in the browser; null where none are shown. */
const LoadedAtContext = createContext<Date | null>(null)

export const LoadedAtProvider = LoadedAtContext.Provider

export function useLoadedAt(): Date | null {
	return useContext(LoadedAtContext)
}

/** Esc inside a dialog closes the dialog, not the story open behind it. */
export function inDialog(target: EventTarget | null): boolean {
	return target instanceof Element && target.closest('[role="dialog"]') !== null
}

/** readOnly is true for viewers and the public; the server enforces it too. */
export function useBoardViewer(): BoardViewer {
	return useContext(BoardViewerContext)
}

/** The scale's values, plus a story's own off-scale estimate so the picker can still show it. */
export function pickerPoints(scale: readonly number[], current: number | null): number[] {
	return current === null || scale.includes(current) ? [...scale] : [...scale, current].sort((a, b) => a - b)
}
