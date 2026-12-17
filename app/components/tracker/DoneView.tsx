import type { ReactNode } from 'react'
import { formatIterationDate } from '~/utils/iteration-planning'
import { iterationEndDate, iterationStartDate, unclampedIterationAt } from '~/utils/iterations'
import type { Story } from './types'

type DoneIteration = { iteration: number; start: Date; end: Date; points: number; stories: Story[] }

export function groupDoneByIteration(stories: Story[], projectStart: Date, lengthDays: number): DoneIteration[] {
	const acceptedAt = (s: Story) => new Date(s.acceptedAt ?? s.updatedAt)
	const groups = new Map<number, Story[]>()
	for (const story of stories) {
		const n = unclampedIterationAt(projectStart, lengthDays, acceptedAt(story))
		const group = groups.get(n)
		if (group) group.push(story)
		else groups.set(n, [story])
	}
	return [...groups.entries()]
		.sort(([a], [b]) => b - a)
		.map(([iteration, group]) => ({
			iteration,
			start: iterationStartDate(projectStart, lengthDays, iteration),
			end: iterationEndDate(projectStart, lengthDays, iteration),
			points: group.reduce((sum, s) => sum + (s.points ?? 0), 0),
			stories: group.sort((a, b) => acceptedAt(b).getTime() - acceptedAt(a).getTime()),
		}))
}

export function DoneView({
	stories,
	projectStart,
	iterationLength,
	renderStory,
}: {
	stories: Story[]
	projectStart: Date
	iterationLength: number
	renderStory: (story: Story) => ReactNode
}) {
	return groupDoneByIteration(stories, projectStart, iterationLength).map(group => (
		<section key={group.iteration} aria-label={`Iteration starting ${formatIterationDate(group.start)}`}>
			<div className='sticky top-0 z-10 flex items-center gap-2 border-y border-slate-600/50 bg-slate-800/95 px-3 py-2 text-xs'>
				<span className='font-semibold text-slate-300'>
					{formatIterationDate(group.start)} to {formatIterationDate(group.end)}
				</span>
				<div className='flex-1' />
				<span className='tabular-nums text-slate-500'>
					{group.points} {group.points === 1 ? 'point' : 'points'}
				</span>
			</div>
			{group.stories.map(renderStory)}
		</section>
	))
}
