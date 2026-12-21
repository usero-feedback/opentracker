import type { ChangelogDay } from '~/changelog/changelog'
import { formatPostDate, lastModified, posts, type BlogPost } from './posts'
import { HOSTED_SITE, PRIVACY_UPDATED, SITE_URL } from '~/utils/seo'

// Bump when the home page copy changes, so the sitemap's lastmod stays honest.
export const HOME_UPDATED = '2026-12-17'

function escapeXml(text: string): string {
	return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;')
}

export function buildSitemap(list: BlogPost[], changelog: ChangelogDay[], hostedSite = HOSTED_SITE): string {
	const newestPost = list.map(lastModified).sort().at(-1) ?? HOME_UPDATED
	const entries = [
		{ loc: `${SITE_URL}/`, lastmod: HOME_UPDATED },
		{ loc: `${SITE_URL}/blog`, lastmod: newestPost },
		...(hostedSite ? [{ loc: `${SITE_URL}/privacy`, lastmod: PRIVACY_UPDATED }] : []),
		...list.map(post => ({ loc: `${SITE_URL}/blog/${post.slug}`, lastmod: lastModified(post) })),
		...changelog.slice(0, 1).map(newest => ({ loc: `${SITE_URL}/changelog`, lastmod: newest.date })),
	]
	const urls = entries.map(
		entry => `  <url>\n    <loc>${escapeXml(entry.loc)}</loc>\n    <lastmod>${entry.lastmod}</lastmod>\n  </url>`,
	)
	return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls.join('\n')}\n</urlset>\n`
}

type FeedItem = { title: string; url: string; date: string; description: string }

function rss(channel: { title: string; path: string; description: string }, items: FeedItem[]): string {
	return [
		'<?xml version="1.0" encoding="UTF-8"?>',
		'<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom">',
		'  <channel>',
		`    <title>${escapeXml(channel.title)}</title>`,
		`    <link>${SITE_URL}${channel.path}</link>`,
		`    <description>${escapeXml(channel.description)}</description>`,
		'    <language>en</language>',
		`    <atom:link href="${SITE_URL}${channel.path}/rss.xml" rel="self" type="application/rss+xml" />`,
		...items.map(item =>
			[
				'    <item>',
				`      <title>${escapeXml(item.title)}</title>`,
				`      <link>${item.url}</link>`,
				`      <guid isPermaLink="true">${item.url}</guid>`,
				`      <pubDate>${new Date(`${item.date}T00:00:00Z`).toUTCString()}</pubDate>`,
				`      <description>${escapeXml(item.description)}</description>`,
				'    </item>',
			].join('\n'),
		),
		'  </channel>',
		'</rss>',
		'',
	].join('\n')
}

export function buildRss(list: BlogPost[] = posts): string {
	return rss(
		{
			title: 'opentracker blog',
			path: '/blog',
			description: 'Notes on Pivotal Tracker, velocity and opentracker, the open source rebuild.',
		},
		list.map(post => ({
			title: post.title,
			url: `${SITE_URL}/blog/${post.slug}`,
			date: post.publishDate,
			description: post.description,
		})),
	)
}

/** One item a day, whose description is HTML, as feed readers expect. */
export function buildChangelogRss(days: ChangelogDay[]): string {
	return rss(
		{ title: 'opentracker changelog', path: '/changelog', description: 'What changed in opentracker, newest first.' },
		days.map(({ date, changes }) => ({
			title: formatPostDate(date),
			url: `${SITE_URL}/changelog#${date}`,
			date,
			description: `<ul>${changes.map(change => `<li>${escapeXml(change)}</li>`).join('')}</ul>`,
		})),
	)
}
