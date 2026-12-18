import type { ReactNode } from 'react'
import { formatIterationDate } from '~/utils/iteration-planning'
import { iterationEndDate, iterationStartDate, unclampedIterationAt, type IterationCalendar } from '~/utils/iterations'
import type { Story } from './types'

type DoneIteration = { iteration: number; start: Date; end: Date; points: number; stories: Story[] }

export function groupDoneByIteration(stories: Story[], calendar: IterationCalendar): DoneIteration[] {
	const acceptedAt = (s: Story) => new Date(s.acceptedAt ?? s.updatedAt)
	const groups = new Map<number, Story[]>()
	for (const story of stories) {
		const n = unclampedIterationAt(calendar, acceptedAt(story))
		const group = groups.get(n)
		if (group) group.push(story)
		else groups.set(n, [story])
	}
	return [...groups.entries()]
		.sort(([a], [b]) => b - a)
		.map(([iteration, group]) => ({
			iteration,
			start: iterationStartDate(calendar, iteration),
			end: iterationEndDate(calendar, iteration),
			points: group.reduce((sum, s) => sum + (s.points ?? 0), 0),
			stories: group.sort((a, b) => acceptedAt(b).getTime() - acceptedAt(a).getTime()),
		}))
}

/** The newest iterations holding at least `limit` stories, whole, so each shown iteration's points stay true. */
export function windowDone(stories: Story[], calendar: IterationCalendar, limit: number): Story[] {
	if (stories.length <= limit) return stories
	const shown: Story[] = []
	for (const group of groupDoneByIteration(stories, calendar)) {
		if (shown.length >= limit) break
		shown.push(...group.stories)
	}
	return shown
}

// "14 Dec to 20 Dec" this year, "17 Mar to 23 Mar 2025" for an earlier one
export function iterationRangeLabel(start: Date, end: Date, now = new Date()): string {
	const withYear = (date: Date) =>
		date.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' })
	const spansYears = start.getUTCFullYear() !== end.getUTCFullYear()
	const endText = spansYears || end.getUTCFullYear() !== now.getUTCFullYear() ? withYear(end) : formatIterationDate(end)
	return `${spansYears ? withYear(start) : formatIterationDate(start)} to ${endText}`
}

export function DoneView({
	stories,
	calendar,
	renderStory,
}: {
	stories: Story[]
	calendar: IterationCalendar
	renderStory: (story: Story) => ReactNode
}) {
	return groupDoneByIteration(stories, calendar).map(group => (
		<section key={group.iteration} aria-label={`Iteration ${iterationRangeLabel(group.start, group.end)}`}>
			<div className='sticky top-0 z-10 flex items-center gap-2 border-y border-slate-600/50 bg-slate-800/95 px-3 py-2 text-xs'>
				<span className='font-semibold text-slate-300' suppressHydrationWarning>
					{iterationRangeLabel(group.start, group.end)}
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
