import { Link } from 'react-router'
import { posts } from '~/blog/posts'
import { BacklogDemo } from '~/components/BacklogDemo'
import { GITHUB_URL, SiteFooter } from '~/components/SiteFooter'
import { Button } from '~/components/ui/button'

export function LandingPage() {
	return (
		<div className='min-h-screen bg-[#0a0a0b] text-white'>
			{/* Hero */}
			<section className='px-6 pt-10 pb-20 md:pt-20'>
				<div className='max-w-5xl mx-auto'>
					<h1 className='text-[2.75rem] leading-[1.02] md:text-7xl md:leading-[0.98] font-semibold tracking-[-0.035em] text-white/95'>
						The open source
						<br />
						Pivotal Tracker
					</h1>
					<p className='mt-7 max-w-xl text-lg md:text-xl text-white/60 leading-relaxed'>
						Icebox, backlog and current iteration. Stories pointed 1, 2, 4 or 8, and iterations that fill to your velocity on
						their own. Use it free here or run your own copy.
					</p>

					<div className='mt-9 flex flex-wrap items-center gap-x-7 gap-y-4'>
						<Link to='/signup'>
							<Button
								size='lg'
								className='bg-amber-400 hover:bg-amber-300 text-black font-semibold px-7 h-12 text-base rounded-lg'
							>
								Create a free board
							</Button>
						</Link>
						<a
							href={GITHUB_URL}
							target='_blank'
							rel='noreferrer'
							className='inline-flex items-center gap-2 text-white/65 hover:text-white transition-colors text-base'
						>
							<GithubMark className='h-4 w-4' />
							Self-host it, MIT licensed
						</a>
					</div>

					{/* Phones get the current iteration column only, at a size you can read */}
					<figure className='mt-16 aspect-[3/4] sm:aspect-auto rounded-xl border border-white/10 bg-[#111113] overflow-hidden shadow-2xl shadow-black/60'>
						<picture>
							<source srcSet='/imgs/opentracker-screenshot.avif' type='image/avif' />
							<source srcSet='/imgs/opentracker-screenshot.webp' type='image/webp' />
							<img
								src='/imgs/opentracker-screenshot.jpg'
								alt='An opentracker board: the current iteration with Accept, Reject, Deliver, Finish and Start buttons, a release marker, the next iteration, and the icebox'
								width={1325}
								height={1109}
								fetchPriority='high'
								className='w-full h-full object-cover object-left-top sm:h-auto max-sm:w-[200%] max-sm:max-w-none'
							/>
						</picture>
					</figure>
				</div>
			</section>

			{/* The backlog plans itself */}
			<section className='px-6 py-20 md:py-28 border-t border-white/5'>
				<div className='max-w-5xl mx-auto grid md:grid-cols-[1fr_1.25fr] gap-12 md:gap-16 items-start'>
					<div className='min-w-0 md:sticky md:top-10'>
						<h2 className='text-3xl md:text-4xl font-semibold tracking-tight text-white/90'>The backlog plans itself</h2>
						<p className='mt-5 text-white/60 leading-relaxed text-lg'>
							Put the stories in order and set a velocity. The board works out which week each one lands in, the same way Tracker
							did.
						</p>
						<p className='mt-4 text-white/45 leading-relaxed'>
							The columns only say when: icebox for unplanned, backlog for planned, current for this week. Where a story is up to
							lives on the story itself.
						</p>
					</div>
					<BacklogDemo />
				</div>
			</section>

			{/* Story states */}
			<section className='px-6 py-20 md:py-28 border-t border-white/5'>
				<div className='max-w-5xl mx-auto'>
					<h2 className='text-3xl md:text-4xl font-semibold tracking-tight text-white/90'>Start, finish, deliver, accept</h2>
					<p className='mt-5 max-w-2xl text-white/60 leading-relaxed text-lg'>
						Tracker's buttons, in Tracker's order. A rejected story goes back into the current iteration with your review comments
						on it.
					</p>
					<ol className='mt-10 flex flex-wrap items-center gap-x-3 gap-y-4' aria-label='Story states in order'>
						<StateStep tone='slate' label='Start' />
						<StepGap />
						<StateStep tone='blue' label='Finish' />
						<StepGap />
						<StateStep tone='orange' label='Deliver' />
						<StepGap />
						<li className='flex items-center gap-2'>
							<StateChip tone='green'>Accept</StateChip>
							<span className='text-sm text-white/35'>or</span>
							<StateChip tone='red'>Reject</StateChip>
						</li>
					</ol>
				</div>
			</section>

			{/* Agents */}
			<section className='px-6 py-20 md:py-28 border-t border-white/5'>
				<div className='max-w-5xl mx-auto grid md:grid-cols-[1fr_1.25fr] gap-10 md:gap-16 items-start'>
					<div className='min-w-0'>
						<h2 className='text-3xl md:text-4xl font-semibold tracking-tight text-white/90'>Coding agents can use it too</h2>
						<p className='mt-5 text-white/60 leading-relaxed text-lg'>
							There is an MCP server. An agent picks up the top story, marks it started, does the work and marks it finished.
							Delivering and accepting stays with you.
						</p>
					</div>
					<div className='min-w-0'>
						<pre className='rounded-lg border border-white/10 bg-[#111113] px-5 py-4 text-[13px] leading-relaxed font-mono text-white/80 overflow-x-auto'>
							<code>
								<span className='text-white/35'>$ </span>
								{
									'claude mcp add --transport http tracker \\\n    https://tracker.usero.io/mcp \\\n    --header "Authorization: Bearer lt_..."'
								}
							</code>
						</pre>
						<p className='mt-4 text-sm text-white/45 leading-relaxed'>
							Create the key on your profile page. Cursor, OpenCode and any other client that speaks streamable HTTP work the same
							way. There is a REST API too.
						</p>
					</div>
				</div>
			</section>

			{/* Why */}
			<section className='px-6 py-20 md:py-28 border-t border-white/5'>
				<div className='max-w-5xl mx-auto grid md:grid-cols-[1fr_1.25fr] gap-10 md:gap-16 items-start'>
					<h2 className='text-3xl md:text-4xl font-semibold tracking-tight text-white/90'>Why it exists</h2>
					<div className='min-w-0'>
						<p className='text-white/70 leading-relaxed text-lg'>
							I started using Pivotal Tracker in 2020, working with Pivotal Labs, and kept using it until Broadcom shut it down on
							30 April 2025. Nothing I tried after that planned the weeks for me, so I rebuilt it. I use it every day.
						</p>
						<p className='mt-5 text-white/45'>Will Smith</p>
						<div className='mt-10 flex flex-col gap-3'>
							<a
								href={GITHUB_URL}
								target='_blank'
								rel='noreferrer'
								className='group flex items-center justify-between gap-4 rounded-lg border border-white/10 px-5 py-4 hover:border-white/25 transition-colors'
							>
								<span className='flex items-center gap-3 min-w-0'>
									<GithubMark className='h-5 w-5 shrink-0 text-white/70' />
									<span className='text-white/85 truncate'>usero-feedback/opentracker</span>
								</span>
								<span className='hidden sm:inline shrink-0 text-white/40 text-sm group-hover:text-white/70 transition-colors'>
									Cloudflare Workers + D1
								</span>
							</a>
							<Link
								to='/signup'
								className='flex items-center justify-between gap-4 rounded-lg border border-amber-400/40 bg-amber-400/5 px-5 py-4 hover:border-amber-400 transition-colors'
							>
								<span className='text-white/85'>tracker.usero.io</span>
								<span className='text-amber-300 text-sm'>Free hosted board</span>
							</Link>
						</div>
					</div>
				</div>
			</section>

			{/* Blog */}
			{posts.length > 0 && (
				<section className='px-6 py-20 md:py-28 border-t border-white/5'>
					<div className='max-w-5xl mx-auto grid md:grid-cols-[1fr_1.25fr] gap-10 md:gap-16 items-start'>
						<div>
							<h2 className='text-3xl md:text-4xl font-semibold tracking-tight text-white/90'>From the blog</h2>
							<Link to='/blog' prefetch='intent' className='mt-5 inline-block text-white/50 hover:text-white transition-colors'>
								All posts
							</Link>
						</div>
						<ul className='min-w-0 border-t border-white/10'>
							{posts.map(post => (
								<li key={post.slug} className='border-b border-white/10'>
									<Link to={`/blog/${post.slug}`} prefetch='intent' className='group block py-5'>
										<span className='block text-lg text-white/85 group-hover:text-amber-300 transition-colors'>{post.title}</span>
										<span className='mt-1 block text-sm text-white/45 leading-relaxed'>{post.description}</span>
									</Link>
								</li>
							))}
						</ul>
					</div>
				</section>
			)}

			<SiteFooter />
		</div>
	)
}

type Tone = 'slate' | 'blue' | 'orange' | 'green' | 'red'

// Same colours as the buttons on the board
const toneClasses: Record<Tone, string> = {
	slate: 'bg-slate-600 text-white',
	blue: 'bg-blue-600 text-white',
	orange: 'bg-orange-500 text-white',
	green: 'bg-emerald-600 text-white',
	red: 'bg-red-600 text-white',
}

function StateChip({ tone, children }: { tone: Tone; children: React.ReactNode }) {
	return (
		<span className={`inline-flex h-10 items-center rounded-md px-4 text-sm font-medium font-mono ${toneClasses[tone]}`}>
			{children}
		</span>
	)
}

function StateStep({ tone, label }: { tone: Tone; label: string }) {
	return (
		<li>
			<StateChip tone={tone}>{label}</StateChip>
		</li>
	)
}

function StepGap() {
	return (
		<li aria-hidden='true' className='text-white/25'>
			<svg viewBox='0 0 16 16' className='h-4 w-4' fill='none' stroke='currentColor' strokeWidth='1.5'>
				<path d='M6 3l5 5-5 5' />
			</svg>
		</li>
	)
}

function GithubMark({ className }: { className?: string }) {
	return (
		<svg viewBox='0 0 16 16' fill='currentColor' aria-hidden='true' className={className}>
			<path d='M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27.68 0 1.36.09 2 .27 1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.013 8.013 0 0016 8c0-4.42-3.58-8-8-8z' />
		</svg>
	)
}
