import { Fragment, type ReactNode } from 'react'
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
	from,
	partialPoints,
	showMore,
	renderStory,
}: {
	stories: Story[]
	calendar: IterationCalendar
	/** The oldest iteration loaded; a linked story from before it goes under `showMore` */
	from: number | null
	/** Points of iterations with stories left out */
	partialPoints: Readonly<Record<number, number>>
	showMore: ReactNode
	renderStory: (story: Story) => ReactNode
}) {
	const groups = groupDoneByIteration(stories, calendar)
	const section = (group: DoneIteration) => {
		const points = partialPoints[group.iteration] ?? group.points
		return (
			<section key={group.iteration} aria-label={`Iteration ${iterationRangeLabel(group.start, group.end)}`}>
				<div className='sticky top-0 z-10 flex items-center gap-2 border-y border-slate-600/50 bg-slate-800/95 px-3 py-2 text-xs'>
					<span className='font-semibold text-slate-300' suppressHydrationWarning>
						{iterationRangeLabel(group.start, group.end)}
					</span>
					<div className='flex-1' />
					<span className='tabular-nums text-slate-500'>
						{points} {points === 1 ? 'point' : 'points'}
					</span>
				</div>
				{group.stories.map(renderStory)}
			</section>
		)
	}
	// One flat keyed list, so an open linked story keeps its edits when Show more reaches it
	return [
		...groups.filter(g => from === null || g.iteration >= from).map(section),
		<Fragment key='show-more'>{showMore}</Fragment>,
		...groups.filter(g => from !== null && g.iteration < from).map(section),
	]
}
