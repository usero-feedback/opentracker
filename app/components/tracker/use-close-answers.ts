import { useEffect, useRef } from 'react'
import { useFetchers } from 'react-router'
import { z } from 'zod'
import { formDataToJson } from '~/utils/deserialise'

const CloseOrReopen = z.object({ type: z.enum(['close', 'reopen']), storyId: z.string() })

/** Runs once the server has closed or reopened a story, before the board that says so has loaded. A card folded meanwhile still counts. */
export function useCloseAnswers(on: Record<'close' | 'reopen', (storyId: string) => void>): void {
	const fetchers = useFetchers()
	const seen = useRef(new WeakSet<object>())
	useEffect(() => {
		for (const { state, data, formData } of fetchers) {
			if (state !== 'loading' || !formData || typeof data !== 'object' || data === null) continue
			if ('error' in data || seen.current.has(data)) continue
			const sent = CloseOrReopen.safeParse(formDataToJson(formData))
			if (!sent.success) continue
			seen.current.add(data)
			on[sent.data.type](sent.data.storyId)
		}
	})
}
