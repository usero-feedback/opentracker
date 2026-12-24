import { useEffect, useRef } from 'react'
import { z } from 'zod'
import { onBoardAnswer } from '~/utils/board-action'

const Settled = z.object({ type: z.enum(['close', 'reopen', 'delete']), storyId: z.string() })
const Closed = z.object({ closedAt: z.date() })

interface Answers {
	/** With the server's time of the close; null from an older server */
	close: (storyId: string, closedAt: Date | null) => void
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
				if (type === 'close') latest.current.close(storyId, Closed.safeParse(answer).data?.closedAt ?? null)
				else latest.current[type](storyId)
			}),
		[],
	)
}
