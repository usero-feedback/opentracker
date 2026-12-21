import { buildChangelogRss } from '~/blog/feeds'
import { changelogDays } from '~/changelog/content.server'

export function loader() {
	return new Response(buildChangelogRss(changelogDays()), {
		headers: { 'Content-Type': 'application/rss+xml; charset=utf-8', 'Cache-Control': 'public, max-age=3600' },
	})
}
