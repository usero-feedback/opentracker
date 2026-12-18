import { Link, type MetaFunction } from 'react-router'
import { formatPostDate, posts } from '~/blog/posts'
import { GeneralErrorBoundary } from '~/components/GeneralErrorBoundary'
import { SiteFooter } from '~/components/SiteFooter'
import { feedLink, pageMeta } from '~/utils/seo'

export const meta: MetaFunction = () => [
	...pageMeta({
		title: 'Blog: Pivotal Tracker, velocity and opentracker',
		description:
			'Notes on Pivotal Tracker after the shutdown: alternatives, how velocity and iterations worked, and running opentracker, the open source rebuild.',
		path: '/blog',
	}),
	feedLink(),
]

export default function Component() {
	return (
		<>
			<main className='px-6 pt-10 pb-24 md:pt-16'>
				<div className='max-w-3xl mx-auto'>
					<h1 className='text-4xl md:text-5xl font-semibold tracking-tight text-slate-50'>Blog</h1>
					<ol className='mt-12 border-t border-slate-800'>
						{posts.map(post => (
							<li key={post.slug} className='border-b border-slate-800'>
								<Link to={`/blog/${post.slug}`} prefetch='intent' className='group block py-8'>
									<p className='text-sm text-slate-400'>
										<time dateTime={post.publishDate}>{formatPostDate(post.publishDate)}</time>
										<span className='ml-4'>{post.readMinutes} min read</span>
									</p>
									<h2 className='mt-2 text-xl md:text-2xl font-semibold tracking-tight text-slate-100 group-hover:text-blue-400 transition-colors'>
										{post.title}
									</h2>
									<p className='mt-3 max-w-2xl text-slate-400 leading-relaxed'>{post.description}</p>
								</Link>
							</li>
						))}
					</ol>
					<p className='mt-8 text-sm text-slate-400'>
						<a href='/blog/rss.xml' className='underline decoration-slate-600 underline-offset-4 hover:text-slate-200'>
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
