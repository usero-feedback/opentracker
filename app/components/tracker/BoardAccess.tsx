import { createContext, useContext } from 'react'
import type { BoardPerson, StoryOwner } from '~/utils/owners'
import { POINT_SCALES } from '~/utils/project-settings'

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
