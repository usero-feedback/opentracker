import { useRef } from 'react'
import { TrendingUp, TrendingDown, Minus } from 'lucide-react'
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '~/components/ui/dialog'
import type { IterationGroup } from '~/utils/iteration-planning'
import { iterationNumberAt, iterationStartDate, type IterationCalendar } from '~/utils/iterations'
import { sumPoints } from '~/utils/my-work'
import { BurnCharts, TryAgain } from './BurnCharts'
import type { Story } from './types'
import { useVelocityReport } from './use-velocity-report'

type BarTone = 'met' | 'near' | 'below' | 'running'
const BAR_TONE_ORDER: BarTone[] = ['met', 'near', 'below', 'running']
const BAR_TONES: Record<BarTone, { fill: string; label: string }> = {
	met: { fill: '#10b981', label: 'Met target' },
	near: { fill: '#f59e0b', label: '80-99% of target' },
	below: { fill: '#ef4444', label: 'Below 80%' },
	running: { fill: '#64748b', label: 'In progress' },
}

interface VelocityViewProps {
	/** Every accepted story there is */
	doneCount: number
	/** Mean of the last velocityWindow completed iterations */
	averageVelocity: number
	velocityWindow: number
	targetVelocity: number
	currentIteration: IterationGroup<Story> | undefined
	acceptedStories: Story[]
	calendar: IterationCalendar
	open: boolean
	onOpenChange: (open: boolean) => void
}

export function VelocityView({ open, onOpenChange, ...report }: VelocityViewProps) {
	const contentRef = useRef<HTMLDivElement>(null)
	return (
		<Dialog open={open} onOpenChange={onOpenChange}>
			<DialogContent
				ref={contentRef}
				// Focus the report itself, not the first chart, so no tooltip opens on its own
				onOpenAutoFocus={event => {
					event.preventDefault()
					contentRef.current?.focus()
				}}
				className='max-w-4xl bg-slate-900 border-slate-700 text-slate-100 max-h-[90vh] overflow-y-auto focus:outline-none'
			>
				<DialogHeader className='border-b border-slate-700 pb-4'>
					<DialogTitle className='flex items-center gap-3 text-slate-100'>
						<TrendingUp className='h-5 w-5 text-blue-400' />
						Velocity Report
					</DialogTitle>
				</DialogHeader>
				<Report open={open} {...report} />
			</DialogContent>
		</Dialog>
	)
}

function Report({
	doneCount,
	averageVelocity: average,
	velocityWindow,
	targetVelocity,
	currentIteration: plannedIteration,
	acceptedStories,
	calendar,
	open,
}: Omit<VelocityViewProps, 'onOpenChange'>) {
	const acceptedNow = sumPoints(acceptedStories)
	// Loads again when a teammate's accept changes the board under it
	const [report, retry] = useVelocityReport(open, `${doneCount}/${acceptedNow}/${average}`)
	const loaded = report.data?.bars
	const data = loaded ?? []
	const currentNumber = data.at(-1)?.iteration ?? iterationNumberAt(calendar, new Date())
	const currentPoints = data.at(-1)?.points ?? acceptedNow

	// Calculate trend (comparing average to target)
	const trend = average > targetVelocity ? 'up' : average < targetVelocity ? 'down' : 'stable'
	const trendDiff = Math.abs(average - targetVelocity)

	// The last bar is the iteration still running; until one before it exists, the average is the project's starting velocity.
	// Before the bars are here, an accept from before this iteration says there will be one
	const measured = loaded ? loaded.length > 1 : currentNumber > 1 && doneCount > acceptedStories.length

	// Round the top up to a multiple of 4 so every tick is a whole number
	const maxPoints = Math.max(4, Math.ceil((Math.max(...data.map(d => d.points), targetVelocity) * 1.1) / 4) * 4)
	const chartHeight = 280
	const chartWidth = 600
	const barWidth = Math.min(40, chartWidth / (data.length * 1.5))
	const spacing = barWidth * 0.3

	// The running iteration isn't judged against the target yet
	const toneOf = (points: number, index: number): BarTone =>
		index === data.length - 1 ? 'running' : points >= targetVelocity ? 'met' : points >= targetVelocity * 0.8 ? 'near' : 'below'
	const tonesShown = new Set(data.map((point, index) => toneOf(point.points, index)))

	// Format date for display
	const formatDate = (date: Date): string => {
		return date.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' })
	}

	const burnCharts = (
		<BurnCharts
			report={report}
			onRetry={retry}
			currentIteration={plannedIteration}
			acceptedStories={acceptedStories}
			calendar={calendar}
		/>
	)

	// Until an iteration finishes there is nothing to average or compare, only this iteration's burn
	if (!measured) return burnCharts
	return (
		<>
			{/* Stats Cards */}
			<div className='grid grid-cols-1 sm:grid-cols-3 gap-4 py-4 border-b border-slate-800'>
				<div className='bg-slate-800/50 rounded-lg p-4 border border-slate-700/50'>
					<div className='text-xs text-slate-500 mb-1'>Average velocity</div>
					<div className='text-2xl font-bold text-slate-100'>{average}</div>
					<div className='text-xs text-slate-400 mt-1'>
						{velocityWindow === 1 ? 'Last iteration' : `Last ${velocityWindow} iterations`}
					</div>
				</div>

				<div className='bg-slate-800/50 rounded-lg p-4 border border-slate-700/50'>
					<div className='text-xs text-slate-500 mb-1'>Current Iteration</div>
					<div className='text-2xl font-bold text-slate-100'>{currentPoints}</div>
					<div className='text-xs text-slate-400 mt-1'>{formatDate(iterationStartDate(calendar, currentNumber))}</div>
				</div>

				<div className='bg-slate-800/50 rounded-lg p-4 border border-slate-700/50'>
					<div className='text-xs text-slate-500 mb-1'>Trend</div>
					<div className='flex items-center gap-2'>
						{trend === 'up' && (
							<>
								<TrendingUp className='h-5 w-5 text-green-400' />
								<span className='text-2xl font-bold text-green-400'>+{trendDiff}</span>
							</>
						)}
						{trend === 'down' && (
							<>
								<TrendingDown className='h-5 w-5 text-red-400' />
								<span className='text-2xl font-bold text-red-400'>-{trendDiff}</span>
							</>
						)}
						{trend === 'stable' && (
							<>
								<Minus className='h-5 w-5 text-slate-400' />
								<span className='text-2xl font-bold text-slate-400'>0</span>
							</>
						)}
					</div>
					<div className='text-xs text-slate-400 mt-1'>vs. target {targetVelocity}</div>
				</div>
			</div>

			{/* Chart */}
			{/* min-w-0 keeps the wide bar chart scrolling inside the dialog instead of widening it on phones */}
			<div className='py-6 min-w-0'>
				<div className='text-sm font-medium text-slate-300 mb-4'>Points Completed Per Iteration</div>

				<div className='relative overflow-x-auto'>
					<svg width={Math.max(chartWidth, data.length * (barWidth + spacing))} height={chartHeight + 60} className='mx-auto'>
						{/* Grid lines, with no scale until the bars are here to set it */}
						{(loaded ? [0, 0.25, 0.5, 0.75, 1] : [0]).map(fraction => {
							const y = chartHeight - chartHeight * fraction
							const value = Math.round(maxPoints * fraction)
							return (
								<g key={fraction}>
									<line
										x1={0}
										y1={y}
										x2={Math.max(chartWidth, data.length * (barWidth + spacing))}
										y2={y}
										stroke='#334155'
										strokeWidth='1'
										strokeDasharray='4 4'
									/>
									<text x={-8} y={y + 4} textAnchor='end' className='text-xs fill-slate-500'>
										{loaded && value}
									</text>
								</g>
							)
						})}

						{/* Target velocity line */}
						{loaded && targetVelocity > 0 && (
							<>
								<line
									x1={0}
									y1={chartHeight - (targetVelocity / maxPoints) * chartHeight}
									x2={Math.max(chartWidth, data.length * (barWidth + spacing))}
									y2={chartHeight - (targetVelocity / maxPoints) * chartHeight}
									stroke='#3b82f6'
									strokeWidth='2'
									strokeDasharray='6 4'
								/>
								<text
									x={Math.max(chartWidth, data.length * (barWidth + spacing)) - 10}
									y={chartHeight - (targetVelocity / maxPoints) * chartHeight - 8}
									textAnchor='end'
									className='text-xs fill-blue-400 font-medium'
								>
									Target: {targetVelocity}
								</text>
							</>
						)}

						{/* Bars */}
						{data.map((point, index) => {
							const barHeight = (point.points / maxPoints) * chartHeight
							const x = index * (barWidth + spacing) + 30
							const y = chartHeight - barHeight

							const barColor = BAR_TONES[toneOf(point.points, index)].fill

							return (
								<g key={point.iteration}>
									{/* Bar */}
									<rect x={x} y={y} width={barWidth} height={barHeight} fill={barColor} opacity='0.9' rx='2' />

									{/* Value on top */}
									<text x={x + barWidth / 2} y={y - 6} textAnchor='middle' className='text-xs fill-slate-300 font-medium'>
										{point.points}
									</text>

									{/* Iteration number */}
									<text x={x + barWidth / 2} y={chartHeight + 20} textAnchor='middle' className='text-xs fill-slate-400'>
										{point.iteration}
									</text>

									{/* Date range */}
									<text x={x + barWidth / 2} y={chartHeight + 36} textAnchor='middle' className='text-[10px] fill-slate-500'>
										{formatDate(iterationStartDate(calendar, point.iteration))}
									</text>
								</g>
							)
						})}
					</svg>
					{report.status === 'error' && (
						<div className='absolute inset-0 flex items-center justify-center text-sm text-slate-500'>Velocity did not load</div>
					)}
				</div>
				{report.status === 'error' && <TryAgain onClick={retry} />}
			</div>

			{/* Legend: only the colours on screen */}
			<div className='flex flex-wrap items-center justify-center gap-x-6 gap-y-2 text-xs pb-6 border-b border-slate-800'>
				{BAR_TONE_ORDER.filter(tone => tonesShown.has(tone)).map(tone => (
					<div key={tone} className='flex items-center gap-2'>
						<div className='w-3 h-3 rounded' style={{ backgroundColor: BAR_TONES[tone].fill }}></div>
						<span className='text-slate-400'>{BAR_TONES[tone].label}</span>
					</div>
				))}
				<div className='flex items-center gap-2'>
					<div className='w-8 h-0.5 bg-blue-500 border-blue-500' style={{ borderTop: '2px dashed' }}></div>
					<span className='text-slate-400'>Target velocity</span>
				</div>
			</div>

			{burnCharts}
		</>
	)
}
