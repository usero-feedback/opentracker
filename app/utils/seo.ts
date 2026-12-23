import type { MetaDescriptor } from 'react-router'

// Canonical origin for every public page, self-hosted copies included, so search engines index one copy.
export const SITE_URL = 'https://tracker.usero.io'
export const SITE_NAME = 'opentracker'
/** Our own deployment, not a self-hosted copy: only it has the privacy policy and hosted-site.json's ids */
export const HOSTED_SITE = import.meta.env.HOSTED_SITE
// Bump whenever the wording of /privacy changes; it is the date on the page and the sitemap's lastmod.
export const PRIVACY_UPDATED = '2026-12-23'
export const DEFAULT_OG_IMAGE = {
	url: `${SITE_URL}/imgs/og-opentracker-board.jpg`,
	width: 1200,
	height: 630,
	alt: 'opentracker, the open source Pivotal Tracker, next to a board with Accept, Reject, Deliver and Finish buttons',
}

type PageMeta = {
	title: string
	description: string
	path: string
	type?: 'website' | 'article'
	publishedTime?: string
	modifiedTime?: string
	/** Pages that should stay out of search results but still pass on links (login, signup) */
	noindex?: boolean
}

export function pageMeta({
	title,
	description,
	path,
	type = 'website',
	publishedTime,
	modifiedTime,
	noindex = false,
}: PageMeta): MetaDescriptor[] {
	const url = `${SITE_URL}${path}`
	const meta: MetaDescriptor[] = [
		{ title },
		{ name: 'description', content: description },
		{ tagName: 'link', rel: 'canonical', href: url },
		{ name: 'robots', content: noindex ? 'noindex, follow' : 'index, follow' },
		{ property: 'og:site_name', content: SITE_NAME },
		{ property: 'og:type', content: type },
		{ property: 'og:title', content: title },
		{ property: 'og:description', content: description },
		{ property: 'og:url', content: url },
		{ property: 'og:image', content: DEFAULT_OG_IMAGE.url },
		{ property: 'og:image:width', content: String(DEFAULT_OG_IMAGE.width) },
		{ property: 'og:image:height', content: String(DEFAULT_OG_IMAGE.height) },
		{ property: 'og:image:alt', content: DEFAULT_OG_IMAGE.alt },
		{ name: 'twitter:card', content: 'summary_large_image' },
		{ name: 'twitter:title', content: title },
		{ name: 'twitter:description', content: description },
		{ name: 'twitter:image', content: DEFAULT_OG_IMAGE.url },
	]
	if (publishedTime) meta.push({ property: 'article:published_time', content: publishedTime })
	if (modifiedTime) meta.push({ property: 'article:modified_time', content: modifiedTime })
	return meta
}

export function feedLink(title = 'opentracker blog', path = '/blog/rss.xml'): MetaDescriptor {
	return {
		tagName: 'link',
		rel: 'alternate',
		type: 'application/rss+xml',
		title,
		href: `${SITE_URL}${path}`,
	}
}
