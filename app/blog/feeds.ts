import { lastModified, posts, type BlogPost } from './posts'
import { HOSTED_SITE, PRIVACY_UPDATED, SITE_URL } from '~/utils/seo'

// Bump when the home page copy changes, so the sitemap's lastmod stays honest.
export const HOME_UPDATED = '2026-12-17'

function escapeXml(text: string): string {
	return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;')
}

export function buildSitemap(list: BlogPost[] = posts, hostedSite = HOSTED_SITE): string {
	const newestPost = list.map(lastModified).sort().at(-1) ?? HOME_UPDATED
	const entries = [
		{ loc: `${SITE_URL}/`, lastmod: HOME_UPDATED },
		{ loc: `${SITE_URL}/blog`, lastmod: newestPost },
		...(hostedSite ? [{ loc: `${SITE_URL}/privacy`, lastmod: PRIVACY_UPDATED }] : []),
		...list.map(post => ({ loc: `${SITE_URL}/blog/${post.slug}`, lastmod: lastModified(post) })),
	]
	const urls = entries.map(
		entry => `  <url>\n    <loc>${escapeXml(entry.loc)}</loc>\n    <lastmod>${entry.lastmod}</lastmod>\n  </url>`,
	)
	return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls.join('\n')}\n</urlset>\n`
}

export function buildRss(list: BlogPost[] = posts): string {
	const items = list.map(post => {
		const url = `${SITE_URL}/blog/${post.slug}`
		return [
			'    <item>',
			`      <title>${escapeXml(post.title)}</title>`,
			`      <link>${url}</link>`,
			`      <guid isPermaLink="true">${url}</guid>`,
			`      <pubDate>${new Date(`${post.publishDate}T00:00:00Z`).toUTCString()}</pubDate>`,
			`      <description>${escapeXml(post.description)}</description>`,
			'    </item>',
		].join('\n')
	})
	return [
		'<?xml version="1.0" encoding="UTF-8"?>',
		'<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom">',
		'  <channel>',
		'    <title>opentracker blog</title>',
		`    <link>${SITE_URL}/blog</link>`,
		'    <description>Notes on Pivotal Tracker, velocity and opentracker, the open source rebuild.</description>',
		'    <language>en</language>',
		`    <atom:link href="${SITE_URL}/blog/rss.xml" rel="self" type="application/rss+xml" />`,
		...items,
		'  </channel>',
		'</rss>',
		'',
	].join('\n')
}
