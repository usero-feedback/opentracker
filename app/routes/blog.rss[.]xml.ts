import { buildRss } from '~/blog/feeds'

export function loader() {
	return new Response(buildRss(), {
		headers: { 'Content-Type': 'application/rss+xml; charset=utf-8', 'Cache-Control': 'public, max-age=3600' },
	})
}
