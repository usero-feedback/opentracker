import { createContext, useContext } from 'react'

export interface BoardViewer {
	readOnly: boolean
	signedIn: boolean
}

const BoardViewerContext = createContext<BoardViewer>({ readOnly: false, signedIn: true })

export const BoardViewerProvider = BoardViewerContext.Provider

/** Esc inside a dialog closes the dialog, not the story open behind it. */
export function inDialog(target: EventTarget | null): boolean {
	return target instanceof Element && target.closest('[role="dialog"]') !== null
}

/** readOnly is true for anyone but the owner on a public board; the server enforces it too. */
export function useBoardViewer(): BoardViewer {
	return useContext(BoardViewerContext)
}
