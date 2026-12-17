import { useLayoutEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react'
import { cn } from '~/lib/utils'

// Chart inks on the slate-900 dialog: one accent, a neutral for context, the secondary text gray for references
const INK = {
	accent: '#60a5fa',
	context: '#cbd5e1',
	reference: '#94a3b8',
	grid: '#1e293b',
	crosshair: '#475569',
	surface: '#0f172a',
} as const

export type SeriesVariant = 'accent' | 'context' | 'reference'

export interface ChartSeries {
	label: string
	variant: SeriesVariant
	/** One value per x position; null leaves a gap */
	values: ReadonlyArray<number | null>
}

interface BurnChartProps {
	/** Screen reader name for the chart and its table */
	label: string
	series: ReadonlyArray<ChartSeries>
	/** A dashed line across the plot, named at its end */
	marker?: { label: string; value: number } | null
	tooltipTitle: (index: number) => string
	axisStart: string
	axisEnd: string
	/** Shown in place of the plot */
	empty?: string | null
	loading?: boolean
}

const HEIGHT = 188
const MARGIN = { top: 14, right: 34, bottom: 26, left: 30 }

function niceScale(max: number): { top: number; ticks: number[] } {
	if (max <= 0) return { top: 4, ticks: [0, 2, 4] }
	const raw = max / 3
	const magnitude = 10 ** Math.floor(Math.log10(raw))
	const step = Math.max(1, ([1, 2, 5, 10].find(m => m * magnitude >= raw) ?? 10) * magnitude)
	const top = step * Math.ceil(max / step)
	return { top, ticks: Array.from({ length: top / step + 1 }, (_, i) => i * step) }
}

function lastIndex(values: ReadonlyArray<number | null>): number {
	for (let i = values.length - 1; i >= 0; i--) if (values[i] !== null) return i
	return -1
}

function truncate(text: string, max: number): string {
	return text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text
}

function useWidth() {
	const ref = useRef<HTMLDivElement>(null)
	const [width, setWidth] = useState(0)
	useLayoutEffect(() => {
		const el = ref.current
		if (!el) return
		setWidth(el.clientWidth)
		const observer = new ResizeObserver(() => setWidth(el.clientWidth))
		observer.observe(el)
		return () => observer.disconnect()
	}, [])
	return [ref, width] as const
}

export function BurnChart({ label, series, marker, tooltipTitle, axisStart, axisEnd, empty, loading }: BurnChartProps) {
	const [ref, width] = useWidth()
	const [active, setActive] = useState<number | null>(null)

	const count = series[0]?.values.length ?? 0
	const showPlot = !empty && !loading && count > 0
	const plotWidth = Math.max(0, width - MARGIN.left - MARGIN.right)
	const plotHeight = HEIGHT - MARGIN.top - MARGIN.bottom
	const all = series.flatMap(s => s.values.filter((v): v is number => v !== null))
	const { top, ticks } = niceScale(Math.max(0, ...all, marker?.value ?? 0))

	const x = (i: number) => MARGIN.left + (count <= 1 ? plotWidth / 2 : (i * plotWidth) / (count - 1))
	const y = (v: number) => MARGIN.top + plotHeight * (1 - v / top)
	const baseline = y(0)

	const linePath = (values: ReadonlyArray<number | null>) => {
		let d = ''
		let open = false
		values.forEach((v, i) => {
			if (v === null) {
				open = false
				return
			}
			d += `${open ? 'L' : 'M'}${x(i).toFixed(1)} ${y(v).toFixed(1)}`
			open = true
		})
		return d
	}
	const areaPath = (values: ReadonlyArray<number | null>) => {
		const end = lastIndex(values)
		if (end < 0) return ''
		return `${linePath(values.slice(0, end + 1))}L${x(end).toFixed(1)} ${baseline}L${x(0).toFixed(1)} ${baseline}Z`
	}

	const accentEnd = series.find(s => s.variant === 'accent')
	const defaultIndex = accentEnd ? lastIndex(accentEnd.values) : count - 1

	const pick = (event: PointerEvent<SVGSVGElement>) => {
		const box = event.currentTarget.getBoundingClientRect()
		const px = event.clientX - box.left - MARGIN.left
		const index = count <= 1 ? 0 : Math.round((px / plotWidth) * (count - 1))
		setActive(Math.min(count - 1, Math.max(0, index)))
	}
	const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
		const from = active ?? defaultIndex
		const next =
			event.key === 'ArrowLeft'
				? from - 1
				: event.key === 'ArrowRight'
					? from + 1
					: event.key === 'Home'
						? 0
						: event.key === 'End'
							? count - 1
							: null
		if (next === null) return
		event.preventDefault()
		setActive(Math.min(count - 1, Math.max(0, next)))
	}

	// End labels name the value where each solid line stops; a context label too close to the accent one is dropped
	const endLabels = series
		.filter(s => s.variant !== 'reference')
		.flatMap(s => {
			const i = lastIndex(s.values)
			const v = i < 0 ? null : s.values[i]
			return v === null || v === undefined ? [] : [{ series: s, i, v }]
		})
		.filter((label, _, labels) => {
			if (label.series.variant === 'accent') return true
			return !labels.some(other => other.series.variant === 'accent' && Math.abs(y(other.v) - y(label.v)) < 14)
		})

	// Beside the crosshair, never over the point it reads
	const tooltipWidth = 152
	const tooltipLeft =
		active === null ? 0 : x(active) + 12 + tooltipWidth <= width ? x(active) + 12 : Math.max(0, x(active) - 12 - tooltipWidth)

	return (
		<div
			ref={ref}
			className={cn(
				'relative rounded-md outline-none focus-visible:ring-2 focus-visible:ring-blue-400/70 focus-visible:ring-offset-2 focus-visible:ring-offset-slate-900',
				loading && 'opacity-50',
			)}
			style={{ height: HEIGHT }}
			role='group'
			tabIndex={showPlot ? 0 : -1}
			aria-label={showPlot ? `${label}. Use the arrow keys to read each point.` : label}
			onKeyDown={showPlot ? onKeyDown : undefined}
			onFocus={() => showPlot && setActive(a => a ?? defaultIndex)}
			onBlur={() => setActive(null)}
		>
			{width > 0 && (
				<svg
					width={width}
					height={HEIGHT}
					className='block touch-pan-y select-none'
					aria-hidden='true'
					onPointerDown={showPlot ? pick : undefined}
					onPointerMove={showPlot ? pick : undefined}
					onPointerLeave={() => setActive(null)}
				>
					{(showPlot ? ticks : [0]).map(tick => (
						<g key={tick}>
							<line x1={MARGIN.left} x2={MARGIN.left + plotWidth} y1={y(tick)} y2={y(tick)} stroke={INK.grid} strokeWidth={1} />
							{showPlot && (
								<text x={MARGIN.left - 8} y={y(tick) + 4} textAnchor='end' className='fill-slate-400 text-[11px] tabular-nums'>
									{tick}
								</text>
							)}
						</g>
					))}

					{showPlot && (
						<>
							{series
								.filter(s => s.variant === 'accent')
								.map(s => (
									<path key={`area-${s.label}`} d={areaPath(s.values)} fill={INK.accent} fillOpacity={0.12} />
								))}

							{marker && (
								<g>
									<line
										x1={MARGIN.left}
										x2={MARGIN.left + plotWidth}
										y1={y(marker.value)}
										y2={y(marker.value)}
										stroke={INK.reference}
										strokeWidth={1.5}
										strokeDasharray='6 4'
									/>
									{/* Named at the start, where burnup lines sit low */}
									<text x={MARGIN.left + 4} y={y(marker.value) - 6} className='fill-slate-300 text-[11px] tabular-nums'>
										{truncate(marker.label, 22)} {marker.value}
									</text>
								</g>
							)}

							{series.map(s => (
								<path
									key={s.label}
									d={linePath(s.values)}
									fill='none'
									stroke={INK[s.variant]}
									strokeWidth={s.variant === 'reference' ? 1.5 : 2}
									strokeDasharray={s.variant === 'reference' ? '6 4' : undefined}
									strokeLinecap='round'
									strokeLinejoin='round'
								/>
							))}

							{active !== null && (
								<line x1={x(active)} x2={x(active)} y1={MARGIN.top} y2={baseline} stroke={INK.crosshair} strokeWidth={1} />
							)}

							{endLabels.map(({ series: s, i, v }) => (
								<g key={`end-${s.label}`}>
									<circle cx={x(i)} cy={y(v)} r={4} fill={INK[s.variant]} stroke={INK.surface} strokeWidth={2} />
									<text x={x(i) + 9} y={y(v) + 4} className='fill-slate-100 text-xs font-medium tabular-nums'>
										{v}
									</text>
								</g>
							))}

							{active !== null &&
								series
									.filter(s => s.variant !== 'reference')
									.map(s => {
										const v = s.values[active]
										return v === null || v === undefined ? null : (
											<circle
												key={`hover-${s.label}`}
												cx={x(active)}
												cy={y(v)}
												r={4}
												fill={INK[s.variant]}
												stroke={INK.surface}
												strokeWidth={2}
											/>
										)
									})}
						</>
					)}

					<text x={MARGIN.left} y={HEIGHT - 6} className='fill-slate-400 text-[11px]'>
						{axisStart}
					</text>
					<text x={MARGIN.left + plotWidth} y={HEIGHT - 6} textAnchor='end' className='fill-slate-400 text-[11px]'>
						{axisEnd}
					</text>
				</svg>
			)}

			{empty && !loading && (
				<div
					className='absolute inset-x-0 flex items-center justify-center text-sm text-slate-500'
					style={{ top: 0, height: baseline }}
				>
					{empty}
				</div>
			)}

			{showPlot && active !== null && (
				<div
					className='pointer-events-none absolute top-0 rounded-md border border-slate-700 bg-slate-950/95 px-3 py-2 text-xs shadow-lg'
					style={{ left: tooltipLeft, width: tooltipWidth }}
				>
					<div className='mb-1.5 text-slate-400'>{tooltipTitle(active)}</div>
					{series.map(s => {
						const v = s.values[active]
						if (v === null || v === undefined) return null
						return (
							<div key={s.label} className='flex items-center gap-2 leading-5'>
								<LineKey variant={s.variant} />
								<span className='font-semibold tabular-nums text-slate-100'>{v}</span>
								<span className='text-slate-400'>{s.label}</span>
							</div>
						)
					})}
					{marker && (
						<div className='flex items-center gap-2 leading-5'>
							<LineKey variant='reference' />
							<span className='font-semibold tabular-nums text-slate-100'>{marker.value}</span>
							<span className='truncate text-slate-400'>{marker.label}</span>
						</div>
					)}
				</div>
			)}

			{/* A table ignores the 1px box of sr-only, so the wrapper carries it */}
			{showPlot && (
				<div className='sr-only'>
					<table>
						<caption>{label}</caption>
						<thead>
							<tr>
								<th scope='col'>Point</th>
								{series.map(s => (
									<th key={s.label} scope='col'>
										{s.label}
									</th>
								))}
							</tr>
						</thead>
						<tbody>
							{Array.from({ length: count }, (_, i) => (
								<tr key={i}>
									<th scope='row'>{tooltipTitle(i)}</th>
									{series.map(s => (
										<td key={s.label}>{s.values[i] ?? ''}</td>
									))}
								</tr>
							))}
						</tbody>
					</table>
				</div>
			)}
		</div>
	)
}

export function LineKey({ variant }: { variant: SeriesVariant }) {
	return (
		<svg width='14' height='6' aria-hidden='true' className='shrink-0'>
			<line
				x1='1'
				x2='13'
				y1='3'
				y2='3'
				stroke={INK[variant]}
				strokeWidth={variant === 'reference' ? 1.5 : 2}
				strokeDasharray={variant === 'reference' ? '3 2' : undefined}
				strokeLinecap='round'
			/>
		</svg>
	)
}
