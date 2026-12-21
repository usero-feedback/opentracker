import { buildSitemap } from '~/blog/feeds'
import { posts } from '~/blog/posts'
import { changelogDays } from '~/changelog/content.server'

export function loader() {
	return new Response(buildSitemap(posts, changelogDays()), {
		headers: { 'Content-Type': 'application/xml; charset=utf-8', 'Cache-Control': 'public, max-age=3600' },
	})
}
