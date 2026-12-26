import { useFetcher } from 'react-router'
import { jsonToFormData } from '~/utils/deserialise'
import { isEstimable } from '~/utils/project-settings'
import { useBoardViewer } from './BoardAccess'
import type { Story } from './types'

// Tracker's rule: an estimable story gets points before it can start, so velocity stays honest
export function needsEstimate(story: Pick<Story, 'type' | 'points' | 'state'>, estimateBugsAndChores: boolean): boolean {
	return (
		isEstimable(story.type, { estimateBugsAndChores }) &&
		story.points === null &&
		(story.state === 'unscheduled' || story.state === 'unstarted')
	)
}

export function EstimateButtons({ storyId }: { storyId: string }) {
	const fetcher = useFetcher()
	const { pointValues } = useBoardViewer()
	const pending = fetcher.state !== 'idle'

	return (
		<div role='group' aria-label='Estimate' className='flex items-center gap-0.5'>
			{pointValues.map(points => (
				<button
					key={points}
					type='button'
					data-key={points}
					disabled={pending}
					onClick={() => fetcher.submit(jsonToFormData({ type: 'update', storyId, points: String(points) }), { method: 'POST' })}
					className='h-7 w-7 rounded text-xs font-semibold tabular-nums text-slate-300 bg-slate-700/70 transition-colors hover:bg-slate-500 hover:text-white disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-400'
					aria-label={`Estimate ${points} ${points === 1 ? 'point' : 'points'}`}
				>
					{points}
				</button>
			))}
		</div>
	)
}
