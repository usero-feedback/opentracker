import { getPost } from './posts'

const files = import.meta.glob<string>('./content/*.md', { query: '?raw', import: 'default', eager: true })

// The markdown body of a registered post, or null.
export function getPostBody(slug: string): string | null {
	if (!getPost(slug)) return null
	return files[`./content/${slug}.md`] ?? null
}

// /blog/<slug>.md: the post as one markdown document, title first.
export function postMarkdownResponse(slug: string): Response {
	const post = getPost(slug)
	const body = getPostBody(slug)
	if (!post || body === null) {
		throw new Response('Not found', { status: 404, headers: { 'Content-Type': 'text/plain; charset=utf-8' } })
	}
	return new Response(`# ${post.title}\n\n${body}`, {
		headers: {
			'Content-Type': 'text/markdown; charset=utf-8',
			'Cache-Control': 'public, max-age=300',
		},
	})
}
