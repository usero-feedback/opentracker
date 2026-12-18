import { Link } from 'react-router'
import { posts } from '~/blog/posts'
import { BacklogDemo } from '~/components/BacklogDemo'
import { GITHUB_URL, SiteFooter } from '~/components/SiteFooter'

// Absolute, so self-hosted copies still point at the board opentracker is built on
const OUR_BOARD_URL = 'https://tracker.usero.io/tracker/cmxrh85e90001sp0d2fguli3g'

const focusRing = 'rounded focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-blue-400'
const section = 'mx-auto max-w-6xl px-4 py-20 md:px-6 md:py-24'
const heading = 'text-3xl md:text-4xl font-semibold tracking-tight text-slate-50 text-balance'

export function LandingPage() {
	return (
		<>
			<section className='mx-auto grid max-w-6xl items-start gap-12 px-4 pt-8 pb-20 md:px-6 md:pt-16 md:pb-24 lg:grid-cols-[1.15fr_1fr] lg:gap-16'>
				<div className='min-w-0'>
					<h1 className='text-[2.75rem] leading-[1.02] md:text-6xl md:leading-none font-semibold tracking-[-0.035em] text-slate-50 text-balance'>
						The open source Pivotal Tracker
					</h1>
					<p className='mt-6 max-w-xl text-lg leading-relaxed text-slate-300 text-pretty'>
						Icebox, backlog and current iteration. The backlog splits itself into iterations that fit your velocity and replans
						when you drag. If you kept your Tracker CSV export, your board comes back with it.
					</p>
					<div className='mt-8 flex flex-wrap items-center gap-3'>
						<Link
							to='/signup'
							className={`inline-flex h-12 items-center bg-blue-600 px-6 font-semibold text-white hover:bg-blue-500 transition-colors ${focusRing}`}
						>
							Start a free board
						</Link>
						<a
							href={OUR_BOARD_URL}
							className={`inline-flex h-12 items-center border border-slate-600 px-6 font-semibold text-slate-100 hover:bg-slate-800 transition-colors ${focusRing}`}
						>
							See the board we build opentracker on
						</a>
					</div>
					<a
						href={GITHUB_URL}
						target='_blank'
						rel='noreferrer'
						className={`mt-6 inline-flex items-center gap-2 text-sm text-slate-400 hover:text-slate-200 transition-colors ${focusRing}`}
					>
						<GithubMark className='h-4 w-4 shrink-0' />
						MIT licensed, run your own copy from GitHub
					</a>
				</div>
				<BacklogDemo />
			</section>

			<div className='border-t border-slate-800'>
				<section className={section}>
					<div className='grid items-start gap-6 lg:grid-cols-[1fr_1.15fr] lg:gap-16'>
						<h2 className={heading}>We plan opentracker in opentracker</h2>
						<div className='text-lg leading-relaxed text-slate-300'>
							<p>
								I worked with Pivotal Labs in 2020 and used Tracker until Broadcom shut it down on 30 April 2025. I use this every
								day now, and{' '}
								<a
									href={OUR_BOARD_URL}
									className={`text-blue-400 underline decoration-blue-400/40 underline-offset-4 hover:decoration-blue-400 ${focusRing}`}
								>
									our board is public
								</a>
								.
							</p>
							<p className='mt-4'>
								You can invite your team, and stories have owners and epics. Each one keeps its history, so you can put an old
								value back. Export the lot as CSV or JSON.
							</p>
						</div>
					</div>
					<figure className='mt-12'>
						<picture>
							{/* Phones get the app's own phone layout, at a size you can read */}
							<source
								media='(max-width: 639px)'
								srcSet='/imgs/sample-board-phone.avif'
								type='image/avif'
								width={780}
								height={1240}
							/>
							<source
								media='(max-width: 639px)'
								srcSet='/imgs/sample-board-phone.webp'
								type='image/webp'
								width={780}
								height={1240}
							/>
							<source srcSet='/imgs/sample-board.avif' type='image/avif' />
							<source srcSet='/imgs/sample-board.webp' type='image/webp' />
							<img
								src='/imgs/sample-board.jpg'
								alt='An opentracker board: the current iteration with story owners, epic labels and Accept, Reject, Deliver and Finish buttons, next to the icebox'
								width={2208}
								height={1380}
								loading='lazy'
								decoding='async'
								className='h-auto w-full rounded border border-slate-700'
							/>
						</picture>
						<figcaption className='mt-3 text-sm text-slate-400'>A sample project</figcaption>
					</figure>
				</section>
			</div>

			<div className='border-t border-slate-800'>
				<section className={`${section} grid items-start gap-8 lg:grid-cols-[1fr_1.15fr] lg:gap-16`}>
					<div className='min-w-0'>
						<h2 className={heading}>Coding agents work from the board</h2>
						<p className='mt-5 text-lg leading-relaxed text-slate-300'>
							Claude Code, or any agent that speaks MCP, takes the top story and marks it finished when it's done. You accept or
							reject it. Every move shows up live on everyone's board.
						</p>
					</div>
					<div className='min-w-0 lg:pt-1'>
						<pre className='overflow-x-auto rounded border border-slate-700 bg-slate-900 px-5 py-4 font-mono text-[13px] leading-relaxed text-slate-200'>
							<code>
								{
									'claude mcp add --transport http tracker \\\n    https://tracker.usero.io/mcp \\\n    --header "Authorization: Bearer lt_..."'
								}
							</code>
						</pre>
						<p className='mt-4 text-sm leading-relaxed text-slate-400'>
							"Connect an agent" on your board fills in the key. There's a REST API and webhooks too.
						</p>
					</div>
				</section>
			</div>

			{posts.length > 0 && (
				<div className='border-t border-slate-800'>
					<section className={`${section} grid items-start gap-8 lg:grid-cols-[1fr_1.15fr] lg:gap-16`}>
						<div>
							<h2 className={heading}>From the blog</h2>
							<Link
								to='/blog'
								prefetch='intent'
								className={`mt-4 inline-block text-slate-400 hover:text-slate-200 transition-colors ${focusRing}`}
							>
								All posts
							</Link>
						</div>
						<ul className='min-w-0 border-t border-slate-800'>
							{posts.map(post => (
								<li key={post.slug} className='border-b border-slate-800'>
									<Link
										to={`/blog/${post.slug}`}
										prefetch='intent'
										className={`block py-4 text-lg text-slate-200 hover:text-blue-400 transition-colors ${focusRing}`}
									>
										{post.title}
									</Link>
								</li>
							))}
						</ul>
					</section>
				</div>
			)}

			<SiteFooter />
		</>
	)
}

function GithubMark({ className }: { className?: string }) {
	return (
		<svg viewBox='0 0 16 16' fill='currentColor' aria-hidden='true' className={className}>
			<path d='M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27.68 0 1.36.09 2 .27 1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.013 8.013 0 0016 8c0-4.42-3.58-8-8-8z' />
		</svg>
	)
}
