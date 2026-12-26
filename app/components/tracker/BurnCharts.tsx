import { useMemo, type ReactNode } from 'react'
import { burndownSeries } from '~/utils/burn'
import type { IterationGroup } from '~/utils/iteration-planning'
import { iterationStartDate, type IterationCalendar } from '~/utils/iterations'
import { BurnChart, LineKey, type SeriesVariant } from './BurnChart'
import type { Story } from './types'
import type { VelocityReport } from './use-velocity-report'

const shortDate = (date: Date) => date.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' })
const dayDate = (date: Date) =>
	date.toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' })

interface BurnChartsProps {
	report: VelocityReport
	onRetry: () => void
	/** The board's current iteration group, as planned by velocity */
	currentIteration: IterationGroup<Story> | undefined
	/** Accepted in the current iteration */
	acceptedStories: Story[]
	calendar: IterationCalendar
}

export function BurnCharts({ report, onRetry, currentIteration, acceptedStories, calendar }: BurnChartsProps) {
	return (
		<div className='grid min-w-0 gap-10 pt-6 pb-2 md:grid-cols-2 md:gap-8'>
			<Burndown currentIteration={currentIteration} acceptedStories={acceptedStories} calendar={calendar} />
			<Burnup report={report} onRetry={onRetry} calendar={calendar} />
		</div>
	)
}

function Burndown({ currentIteration, acceptedStories, calendar }: Omit<BurnChartsProps, 'report' | 'onRetry'>) {
	const burn = useMemo(() => {
		const now = new Date()
		const stories = [...(currentIteration?.stories ?? []), ...acceptedStories].map(story => ({
			points: story.points,
			createdAt: story.createdAt,
			acceptedAt: story.state === 'accepted' ? story.acceptedAt : null,
		}))
		return burndownSeries(stories, { calendar, now })
	}, [currentIteration, acceptedStories, calendar])

	const nowDay = burn.points.filter(p => p.remaining !== null).length - 1
	const isEmpty = burn.scope === 0
	const last = burn.points[burn.points.length - 1]

	return (
		<Panel
			title='Burndown'
			testId='burndown-chart'
			legend={
				isEmpty
					? []
					: [
							{ label: 'Remaining', variant: 'accent' },
							{ label: 'Ideal', variant: 'reference' },
						]
			}
			summary={isEmpty ? null : <Summary value={burn.remaining} rest={`of ${burn.scope} points left`} />}
		>
			<BurnChart
				label={`Iteration ${burn.iteration} burndown`}
				series={[
					{ label: 'Remaining', variant: 'accent', values: burn.points.map(p => p.remaining) },
					{ label: 'Ideal', variant: 'reference', values: burn.points.map(p => p.ideal) },
				]}
				tooltipTitle={i =>
					i === 0 ? `Start of ${shortDate(burn.startDate)}` : i === nowDay ? 'Now' : `End of ${dayDate(burn.points[i].date)}`
				}
				axisStart={shortDate(burn.startDate)}
				axisEnd={last ? shortDate(last.date) : ''}
				empty={isEmpty ? 'No estimated stories this iteration' : null}
			/>
		</Panel>
	)
}

function Burnup({ report, onRetry, calendar }: Pick<BurnChartsProps, 'report' | 'onRetry' | 'calendar'>) {
	const { status, data } = report
	const points = data?.burnup ?? []
	const latest = points.at(-1)
	// The first point is the baseline, the end of the iteration before the first accept
	const first = points[0]
	const startOf = (iteration: number) => iterationStartDate(calendar, iteration)
	const release = data?.release ?? null
	const isEmpty = data !== null && points.length === 0

	return (
		<Panel
			title='Burnup'
			testId='burnup-chart'
			legend={
				latest
					? [
							{ label: 'Done', variant: 'accent' },
							{ label: 'Scope', variant: 'context' },
						]
					: []
			}
			summary={latest ? <Summary value={latest.accepted} rest={`of ${latest.scope} points done`} /> : null}
		>
			<BurnChart
				label='Burnup by iteration'
				series={[
					{ label: 'Done', variant: 'accent', values: points.map(p => p.accepted) },
					{ label: 'Scope', variant: 'context', values: points.map(p => p.scope) },
				]}
				marker={release && latest ? { label: release.title, value: release.points } : null}
				tooltipTitle={i => {
					const iteration = points[i]?.iteration ?? 0
					if (i === 0) return `Start of iteration ${iteration + 1}, ${shortDate(startOf(iteration + 1))}`
					return i === points.length - 1 ? `Iteration ${iteration} so far` : `End of iteration ${iteration}`
				}}
				axisStart={first ? shortDate(startOf(first.iteration + 1)) : ''}
				axisEnd={first ? 'Today' : ''}
				loading={status === 'loading'}
				empty={status === 'error' ? 'Burnup did not load' : isEmpty ? 'Nothing accepted yet' : null}
			/>
			{status === 'error' && <TryAgain onClick={onRetry} />}
		</Panel>
	)
}

export function TryAgain({ onClick }: { onClick: () => void }) {
	return (
		<button
			type='button'
			onClick={onClick}
			className='mt-2 rounded text-sm font-medium text-blue-400 hover:text-blue-300 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-400/70'
		>
			Try again
		</button>
	)
}

function Panel({
	title,
	testId,
	legend,
	summary,
	children,
}: {
	title: string
	testId: string
	legend: ReadonlyArray<{ label: string; variant: SeriesVariant }>
	summary: ReactNode
	children: ReactNode
}) {
	return (
		<section data-testid={testId} className='min-w-0'>
			<div className='flex flex-wrap items-center justify-between gap-x-4 gap-y-1'>
				<h3 className='text-sm font-medium text-slate-300'>{title}</h3>
				<ul className='flex items-center gap-4 text-xs text-slate-400'>
					{legend.map(item => (
						<li key={item.label} className='flex items-center gap-1.5'>
							<LineKey variant={item.variant} />
							{item.label}
						</li>
					))}
				</ul>
			</div>
			<div className='mt-1 min-h-8'>{summary}</div>
			<div className='mt-3'>{children}</div>
		</section>
	)
}

function Summary({ value, rest }: { value: number; rest: string }) {
	return (
		<p className='text-sm text-slate-400'>
			<span className='mr-1.5 text-2xl font-semibold tabular-nums text-slate-100'>{value}</span>
			{rest}
		</p>
	)
}
