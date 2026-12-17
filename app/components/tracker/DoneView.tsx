import type { ReactNode } from 'react'
import { formatIterationDate } from '~/utils/iteration-planning'
import { iterationEndDate, iterationStartDate } from '~/utils/iterations'
import type { Story } from './types'

const DAY_MS = 24 * 60 * 60 * 1000
const utcDay = (date: Date) => Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate())

type DoneIteration = { iteration: number; start: Date; end: Date; points: number; stories: Story[] }

// Unclamped, so imported history before the project start keeps its own weeks
function iterationOf(acceptedAt: Date, projectStart: Date, lengthDays: number): number {
	return Math.floor((utcDay(acceptedAt) - utcDay(projectStart)) / DAY_MS / lengthDays) + 1
}

export function groupDoneByIteration(stories: Story[], projectStart: Date, lengthDays: number): DoneIteration[] {
	const acceptedAt = (s: Story) => new Date(s.acceptedAt ?? s.updatedAt)
	const groups = new Map<number, Story[]>()
	for (const story of stories) {
		const n = iterationOf(acceptedAt(story), new Date(projectStart), lengthDays)
		groups.set(n, [...(groups.get(n) ?? []), story])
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
