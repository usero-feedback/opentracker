import ReactMarkdown, { type Components } from 'react-markdown'
import { data, Link, useLoaderData, type LoaderFunctionArgs, type MetaFunction } from 'react-router'
import remarkGfm from 'remark-gfm'
import { getPostBody } from '~/blog/content.server'
import { formatPostDate, getPost, lastModified, posts } from '~/blog/posts'
import { articleSchema } from '~/blog/schema'
import { GeneralErrorBoundary } from '~/components/GeneralErrorBoundary'
import { GITHUB_URL, SiteFooter } from '~/components/SiteFooter'
import { feedLink, pageMeta, SITE_URL } from '~/utils/seo'

export function loader({ params }: LoaderFunctionArgs) {
	const slug = params.slug ?? ''
	const post = getPost(slug)
	const body = getPostBody(slug)
	if (!post || body === null) throw new Response('Not found', { status: 404 })
	return data({ post, body })
}

export const meta: MetaFunction<typeof loader> = ({ data }) => {
	if (!data) return [{ title: 'Post not found' }, { name: 'robots', content: 'noindex' }]
	const { post } = data
	return [
		...pageMeta({
			title: post.title,
			description: post.description,
			path: `/blog/${post.slug}`,
			type: 'article',
			publishedTime: post.publishDate,
			modifiedTime: lastModified(post),
		}),
		{ name: 'author', content: post.author },
		feedLink(),
		{ tagName: 'link', rel: 'alternate', type: 'text/markdown', href: `${SITE_URL}/blog/${post.slug}.md` },
		{ 'script:ld+json': articleSchema(post) },
	]
}

const markdownComponents: Components = {
	a: ({ href, children }) => {
		const external = href !== undefined && /^https?:\/\//.test(href) && !href.startsWith(SITE_URL)
		return (
			<a href={href} target={external ? '_blank' : undefined} rel={external ? 'noreferrer' : undefined}>
				{children}
			</a>
		)
	},
	img: ({ src, alt }) => <img src={typeof src === 'string' ? src : undefined} alt={alt ?? ''} loading='lazy' />,
	table: ({ children }) => (
		<div className='not-prose my-8 overflow-x-auto rounded border border-slate-700 lg:-mx-16 xl:-mx-40'>
			<table className='w-full text-left text-sm'>{children}</table>
		</div>
	),
	th: ({ children }) => (
		<th className='border-b border-slate-700 bg-slate-900 px-4 py-3 font-semibold text-slate-200 whitespace-nowrap'>
			{children}
		</th>
	),
	td: ({ children }) => <td className='border-b border-slate-800 px-4 py-3 align-top text-slate-300'>{children}</td>,
}

export default function Component() {
	const { post, body } = useLoaderData<typeof loader>()
	const others = posts.filter(other => other.slug !== post.slug)

	return (
		<>
			<main className='px-6 pt-10 pb-24 md:pt-16'>
				<article className='max-w-[42rem] mx-auto'>
					<Link to='/blog' prefetch='intent' className='text-sm text-slate-400 hover:text-slate-200 transition-colors'>
						Blog
					</Link>
					<h1 className='mt-4 text-[2rem] leading-[1.15] md:text-[2.75rem] md:leading-[1.08] font-semibold tracking-tight text-slate-50 text-balance'>
						{post.title}
					</h1>
					<p className='mt-5 text-sm text-slate-400'>
						{post.author}, <time dateTime={post.publishDate}>{formatPostDate(post.publishDate)}</time>
						<span className='ml-4'>{post.readMinutes} min read</span>
					</p>

					<div
						className={[
							'mt-10 prose prose-invert max-w-none md:text-[1.0625rem]',
							'prose-p:text-slate-300 prose-p:leading-[1.75] prose-li:text-slate-300 prose-li:leading-[1.7]',
							'prose-headings:text-slate-100 prose-headings:font-semibold prose-headings:tracking-tight',
							'prose-h2:mt-14 prose-h2:text-2xl prose-h3:mt-10 prose-h3:text-lg',
							'prose-a:text-blue-400 prose-a:font-normal prose-a:underline prose-a:decoration-blue-400/40 prose-a:underline-offset-4 hover:prose-a:decoration-blue-400',
							'prose-strong:text-slate-100 prose-code:text-slate-200 prose-code:before:content-none prose-code:after:content-none',
							'prose-code:bg-slate-800 prose-code:rounded prose-code:px-1.5 prose-code:py-0.5 prose-code:font-normal prose-code:text-[0.875em]',
							'prose-pre:bg-slate-900 prose-pre:border prose-pre:border-slate-700 prose-pre:rounded',
							'[&_pre_code]:bg-transparent [&_pre_code]:p-0',
							'prose-img:rounded prose-img:border prose-img:border-slate-700',
							'prose-blockquote:border-l-blue-500 prose-blockquote:text-slate-400 prose-blockquote:font-normal prose-blockquote:not-italic',
							'prose-hr:border-slate-800',
						].join(' ')}
					>
						<ReactMarkdown remarkPlugins={[remarkGfm]} components={markdownComponents}>
							{body}
						</ReactMarkdown>
					</div>

					<aside className='mt-16 rounded border border-slate-700 bg-slate-900 px-6 py-6'>
						<p className='text-slate-200 font-medium'>opentracker is free and MIT licensed.</p>
						<div className='mt-4 flex flex-wrap items-center gap-x-6 gap-y-3 text-sm'>
							<Link
								to='/signup'
								className='inline-flex h-10 items-center rounded bg-blue-600 px-5 font-semibold text-white hover:bg-blue-500 transition-colors'
							>
								Start a free board
							</Link>
							<a
								href={GITHUB_URL}
								target='_blank'
								rel='noreferrer'
								className='text-slate-400 hover:text-slate-200 transition-colors'
							>
								Self-host it from GitHub
							</a>
						</div>
					</aside>

					{others.length > 0 && (
						<nav aria-label='More posts' className='mt-16'>
							<h2 className='text-sm font-medium text-slate-400'>More from the blog</h2>
							<ul className='mt-4 border-t border-slate-800'>
								{others.map(other => (
									<li key={other.slug} className='border-b border-slate-800'>
										<Link
											to={`/blog/${other.slug}`}
											prefetch='intent'
											className='block py-4 text-slate-200 hover:text-blue-400 transition-colors'
										>
											{other.title}
										</Link>
									</li>
								))}
							</ul>
						</nav>
					)}
				</article>
			</main>
			<SiteFooter />
		</>
	)
}

export const ErrorBoundary = GeneralErrorBoundary
