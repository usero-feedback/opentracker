import { Bug, Minus, Plus, Settings, Star } from 'lucide-react'
import { useState } from 'react'
import { cn } from '~/lib/utils'

type DemoStory = { title: string; type: 'feature' | 'bug' | 'chore'; points: number | null }

const STORIES: DemoStory[] = [
	{ title: 'Invite teammates by email', type: 'feature', points: 2 },
	{ title: 'Billing page shows the wrong plan', type: 'bug', points: 1 },
	{ title: 'Search across all projects', type: 'feature', points: 4 },
	{ title: 'Upgrade Prisma', type: 'chore', points: null },
	{ title: 'Keyboard shortcut to start a story', type: 'feature', points: 1 },
	{ title: 'Stories lose their labels when moved', type: 'bug', points: 2 },
	{ title: 'Dark mode for the velocity report', type: 'feature', points: 2 },
	{ title: 'Weekly summary email', type: 'feature', points: 4 },
	{ title: 'Drag stories between projects', type: 'feature', points: 8 },
]

const MIN_VELOCITY = 4
const MAX_VELOCITY = 16
// A fixed Monday keeps the prerendered page and the hydrated one identical.
const FIRST_MONDAY = Date.UTC(2027, 0, 4)
const WEEK_MS = 7 * 24 * 60 * 60 * 1000

type Iteration = { start: number; points: number; stories: DemoStory[] }

// Same rule as the board: fill each iteration up to velocity, and a story bigger than velocity gets one to itself.
function planIterations(stories: DemoStory[], velocity: number): Iteration[] {
	const iterations: Iteration[] = []
	let current: Iteration = { start: FIRST_MONDAY, points: 0, stories: [] }
	for (const story of stories) {
		const points = story.points ?? 0
		if (current.points + points > velocity && current.stories.length > 0) {
			iterations.push(current)
			current = { start: current.start + WEEK_MS, points: 0, stories: [] }
		}
		current.points += points
		current.stories.push(story)
	}
	iterations.push(current)
	return iterations
}

function formatWeek(ms: number): string {
	return new Date(ms).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' })
}

export function BacklogDemo() {
	const [velocity, setVelocity] = useState(8)
	const iterations = planIterations(STORIES, velocity)
	const lastWeek = formatWeek(iterations[iterations.length - 1].start)

	return (
		<div className='min-w-0 rounded-xl border border-white/10 bg-slate-950 font-["JetBrains_Mono","SF_Mono","Fira_Code",monospace] text-slate-200 overflow-hidden'>
			<div className='flex items-center justify-between gap-4 border-b border-slate-800 px-4 py-3'>
				<span className='text-sm font-semibold text-slate-100'>Backlog</span>
				<div className='flex items-center gap-2'>
					<span id='demo-velocity-label' className='text-xs text-slate-400'>
						Velocity
					</span>
					<button
						type='button'
						onClick={() => setVelocity(v => Math.max(MIN_VELOCITY, v - 1))}
						disabled={velocity <= MIN_VELOCITY}
						aria-label='Lower velocity'
						className='inline-flex h-9 w-9 items-center justify-center rounded-md border border-slate-700 text-slate-300 hover:bg-slate-800 hover:text-white disabled:opacity-30 disabled:hover:bg-transparent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400 transition-colors'
					>
						<Minus className='h-4 w-4' />
					</button>
					<output
						aria-labelledby='demo-velocity-label'
						aria-live='polite'
						className='w-8 text-center text-base font-semibold tabular-nums text-amber-300'
					>
						{velocity}
					</output>
					<button
						type='button'
						onClick={() => setVelocity(v => Math.min(MAX_VELOCITY, v + 1))}
						disabled={velocity >= MAX_VELOCITY}
						aria-label='Raise velocity'
						className='inline-flex h-9 w-9 items-center justify-center rounded-md border border-slate-700 text-slate-300 hover:bg-slate-800 hover:text-white disabled:opacity-30 disabled:hover:bg-transparent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400 transition-colors'
					>
						<Plus className='h-4 w-4' />
					</button>
				</div>
			</div>

			<ol>
				{iterations.map(iteration => (
					<li key={iteration.start}>
						<div className='flex items-center justify-between bg-slate-900/80 px-4 py-2 text-xs border-b border-slate-800'>
							<span className='text-slate-300'>{formatWeek(iteration.start)}</span>
							<span className='tabular-nums text-slate-500'>
								Pts: {iteration.points}
								<span className='text-slate-600'> of {velocity}</span>
							</span>
						</div>
						<ul>
							{iteration.stories.map(story => (
								<li
									key={story.title}
									className='flex items-center gap-3 border-b border-slate-800/70 px-4 py-2.5 text-[13px] leading-snug'
								>
									<TypeIcon type={story.type} />
									<span
										className={cn(
											'w-5 shrink-0 rounded bg-slate-800 text-center text-xs tabular-nums text-slate-400',
											story.points === null && 'invisible',
										)}
									>
										{story.points ?? 0}
									</span>
									<span className='min-w-0 text-slate-200'>{story.title}</span>
								</li>
							))}
						</ul>
					</li>
				))}
			</ol>
			<p className='px-4 py-3 text-xs text-slate-500' aria-live='polite'>
				Last story lands the week of {lastWeek}.
			</p>
		</div>
	)
}

function TypeIcon({ type }: { type: DemoStory['type'] }) {
	if (type === 'feature') return <Star aria-label='Feature' className='h-4 w-4 shrink-0 text-amber-400' />
	if (type === 'bug') return <Bug aria-label='Bug' className='h-4 w-4 shrink-0 text-red-400' />
	return <Settings aria-label='Chore' className='h-4 w-4 shrink-0 text-slate-500' />
}
