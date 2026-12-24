import { useEffect, useState } from 'react'
import { useParams } from 'react-router'
import { z } from 'zod'

const ReportResponse = z.object({
	// Missing from a server from before they moved here
	bars: z.array(z.object({ iteration: z.number().int(), points: z.number() })).optional(),
	burnup: z.array(z.object({ iteration: z.number().int(), accepted: z.number(), scope: z.number() })),
	release: z.object({ title: z.string(), points: z.number() }).nullable(),
})
type ReportData = z.infer<typeof ReportResponse>

export type VelocityReport = { status: 'loading' | 'error'; data: null } | { status: 'ready'; data: ReportData }

/** The report's bars and burnup, loaded each time it opens and again whenever the board is. */
export function useVelocityReport(open: boolean, board: unknown): [report: VelocityReport, retry: () => void] {
	const { projectId } = useParams()
	const [report, setReport] = useState<VelocityReport>({ status: 'loading', data: null })
	const [attempt, setAttempt] = useState(0)

	useEffect(() => {
		if (!open || !projectId) return
		const controller = new AbortController()
		// What is drawn stays until the new answer is here
		const unlessDrawn = (status: 'loading' | 'error') =>
			setReport(prev => (prev.status === 'ready' ? prev : { status, data: null }))
		unlessDrawn('loading')
		fetch(`/tracker/${projectId}/burnup`, { signal: controller.signal })
			.then(async response => {
				const parsed = response.ok ? ReportResponse.safeParse(await response.json()) : null
				if (controller.signal.aborted) return
				if (parsed?.success) setReport({ status: 'ready', data: parsed.data })
				else unlessDrawn('error')
			})
			.catch(() => {
				if (!controller.signal.aborted) unlessDrawn('error')
			})
		return () => controller.abort()
	}, [open, projectId, board, attempt])

	return [report, () => setAttempt(a => a + 1)]
}
