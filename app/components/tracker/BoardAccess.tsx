import { createContext, useContext } from 'react'

export interface BoardViewer {
	readOnly: boolean
	signedIn: boolean
}

const BoardViewerContext = createContext<BoardViewer>({ readOnly: false, signedIn: true })

export const BoardViewerProvider = BoardViewerContext.Provider

/** readOnly is true for anyone but the owner on a public board; the server enforces it too. */
export function useBoardViewer(): BoardViewer {
	return useContext(BoardViewerContext)
}
