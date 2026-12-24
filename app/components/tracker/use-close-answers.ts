import { useEffect, useRef } from 'react'
import { useFetchers } from 'react-router'
import { z } from 'zod'
import { formDataToJson } from '~/utils/deserialise'

const Settled = z.object({ type: z.enum(['close', 'reopen', 'delete']), storyId: z.string() })
const Closed = z.object({ closedAt: z.date() })

/** Runs once the server has closed, reopened or deleted a story, before the board that says so has loaded. A card folded meanwhile still counts. */
export function useCloseAnswers(on: {
	/** With the server's time of the close; null from an older server */
	close: (storyId: string, closedAt: Date | null) => void
	reopen: (storyId: string) => void
	delete: (storyId: string) => void
}): void {
	const fetchers = useFetchers()
	const seen = useRef(new WeakSet<object>())
	useEffect(() => {
		for (const { state, data, formData } of fetchers) {
			if (state !== 'loading' || !formData || typeof data !== 'object' || data === null) continue
			if ('error' in data || seen.current.has(data)) continue
			const sent = Settled.safeParse(formDataToJson(formData))
			if (!sent.success) continue
			seen.current.add(data)
			if (sent.data.type === 'reopen') on.reopen(sent.data.storyId)
			else if (sent.data.type === 'delete') on.delete(sent.data.storyId)
			else on.close(sent.data.storyId, Closed.safeParse(data).data?.closedAt ?? null)
		}
	})
}
