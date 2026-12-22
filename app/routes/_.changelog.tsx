import { useLoaderData, type MetaFunction } from 'react-router'
import { formatPostDate } from '~/blog/posts'
import { groupByWeek } from '~/changelog/changelog'
import { changelogDays } from '~/changelog/content.server'
import { GeneralErrorBoundary } from '~/components/GeneralErrorBoundary'
import { SiteFooter } from '~/components/SiteFooter'
import { feedLink, pageMeta } from '~/utils/seo'

export const meta: MetaFunction = () => [
	...pageMeta({
		title: 'Changelog · opentracker',
		description: 'What changed in opentracker, the open source Pivotal Tracker, week by week and newest first.',
		path: '/changelog',
	}),
	feedLink('opentracker changelog', '/changelog/rss.xml'),
]

export const loader = () => {
	const days = changelogDays()
	return { updated: days[0]?.date ?? null, weeks: groupByWeek(days) }
}

const weekday = (date: string) =>
	new Date(`${date}T00:00:00Z`).toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' })

export default function Changelog() {
	const { updated, weeks } = useLoaderData<typeof loader>()
	return (
		<>
			<main className='px-6 pt-10 pb-24 md:pt-16'>
				<div className='max-w-3xl mx-auto'>
					<h1 className='text-4xl md:text-5xl font-semibold tracking-tight text-slate-50'>Changelog</h1>
					{updated !== null && (
						<p className='mt-4 text-slate-300'>
							Last updated <time dateTime={updated}>{formatPostDate(updated)}</time>
						</p>
					)}
					<div className='mt-12'>
						{weeks.map(week => (
							<section
								key={week.monday}
								aria-labelledby={`week-${week.monday}`}
								className='grid gap-x-10 gap-y-6 border-t border-slate-800 py-10 md:grid-cols-[11rem_1fr]'
							>
								<h2 id={`week-${week.monday}`} className='text-lg font-semibold tracking-tight text-slate-100'>
									Week of{' '}
									<time dateTime={week.monday} className='whitespace-nowrap'>
										{formatPostDate(week.monday)}
									</time>
								</h2>
								<div className='space-y-8'>
									{week.days.map(day => (
										<div key={day.date} id={day.date} className='scroll-mt-6'>
											<h3 className='text-sm text-slate-400'>
												<time dateTime={day.date}>{weekday(day.date)}</time>
											</h3>
											<ul className='mt-3 list-disc space-y-3 pl-5 leading-relaxed text-slate-300 marker:text-slate-500'>
												{day.changes.map(change => (
													<li key={change} className='text-pretty'>
														{change}
													</li>
												))}
											</ul>
										</div>
									))}
								</div>
							</section>
						))}
					</div>
					<p className='border-t border-slate-800 pt-8 text-sm text-slate-400'>
						<a
							href='/changelog/rss.xml'
							className='rounded underline decoration-slate-600 underline-offset-4 hover:text-slate-200 focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-blue-400'
						>
							RSS feed
						</a>
					</p>
				</div>
			</main>
			<SiteFooter />
		</>
	)
}

export const ErrorBoundary = GeneralErrorBoundary
