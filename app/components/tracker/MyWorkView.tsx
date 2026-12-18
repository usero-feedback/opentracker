import { useState, type ReactNode } from 'react'
import { cn } from '~/lib/utils'
import { LIST_WINDOW } from '~/utils/list-window'
import { sumPoints, windowMyWork, type MyWorkGroup, type MyWorkState } from '~/utils/my-work'
import { storyStateConfig } from './constants'
import { ShowMore } from './ShowMore'
import type { Story } from './types'

const DOT: Record<MyWorkState, string> = {
	rejected: 'bg-red-400',
	started: 'bg-blue-400',
	finished: 'bg-purple-400',
	delivered: 'bg-amber-400',
	unstarted: 'bg-slate-400',
}

export function MyWorkView({ groups, renderStory }: { groups: MyWorkGroup<Story>[]; renderStory: (story: Story) => ReactNode }) {
	const [limit, setLimit] = useState(LIST_WINDOW)
	if (groups.length === 0) {
		return (
			<div className='px-6 py-16 text-center text-sm text-slate-500'>
				<p className='text-slate-300'>Nothing on your plate.</p>
				<p className='mt-1'>Starting a story makes it yours.</p>
			</div>
		)
	}
	const windowed = windowMyWork(groups, limit)
	return (
		<>
			{windowed.groups.map(({ state, stories, shown }) => (
				<MyWorkSection key={state} state={state} count={stories.length} points={sumPoints(stories)}>
					{shown.map(renderStory)}
				</MyWorkSection>
			))}
			<ShowMore hidden={windowed.hidden} onShowMore={() => setLimit(n => n + LIST_WINDOW)} />
		</>
	)
}

/** One state's stories under its heading; count and points are the whole group's, even when not every story shows. */
export function MyWorkSection({
	state,
	count,
	points,
	children,
}: {
	state: MyWorkState
	count: number
	points: number
	children: ReactNode
}) {
	const config = storyStateConfig[state]
	return (
		<section aria-label={config.label} data-testid={`my-work-${state}`}>
			<div className='sticky top-0 z-10 flex items-center gap-2 border-y border-slate-600/50 bg-slate-800/95 px-3 py-2 text-xs'>
				<span aria-hidden className={cn('h-1.5 w-1.5 rounded-full', DOT[state])} />
				<span className={cn('font-semibold', config.textClass)}>{config.label}</span>
				<span className='tabular-nums text-slate-500'>{count}</span>
				<div className='flex-1' />
				{points > 0 && (
					<span className='tabular-nums text-slate-500'>
						{points} {points === 1 ? 'point' : 'points'}
					</span>
				)}
			</div>
			{children}
		</section>
	)
}
