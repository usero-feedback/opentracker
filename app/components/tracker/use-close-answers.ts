import { useEffect, useRef } from 'react'
import { z } from 'zod'
import { onBoardAnswer } from '~/utils/board-action'

const Settled = z.object({ type: z.enum(['close', 'reopen', 'delete']), storyId: z.string() })
const Closed = z.object({ closedAt: z.date(), undo: z.object({ id: z.string() }).optional() })

interface Answers {
	/** With the server's time of the close, null from an older server, and the id to undo it by */
	close: (storyId: string, closedAt: Date | null, undoId: string | undefined) => void
	reopen: (storyId: string) => void
	delete: (storyId: string) => void
}

/** Runs once the server has closed, reopened or deleted a story, before the board that says so has loaded. A card folded meanwhile still counts. */
export function useCloseAnswers(on: Answers): void {
	const latest = useRef(on)
	useEffect(() => {
		latest.current = on
	})
	useEffect(
		() =>
			onBoardAnswer((json, answer) => {
				const sent = Settled.safeParse(json)
				if (!sent.success) return
				const { type, storyId } = sent.data
				if (type === 'close') {
					const closed = Closed.safeParse(answer).data
					latest.current.close(storyId, closed?.closedAt ?? null, closed?.undo?.id)
				} else latest.current[type](storyId)
			}),
		[],
	)
}
