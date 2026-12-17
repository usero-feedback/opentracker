import type { BlogPost } from './posts'
import { lastModified } from './posts'
import { DEFAULT_OG_IMAGE, SITE_NAME, SITE_URL } from '~/utils/seo'

type ArticleSchema = {
	'@context': 'https://schema.org'
	'@type': 'Article'
	headline: string
	description: string
	datePublished: string
	dateModified: string
	author: { '@type': 'Person'; name: string; url: string }
	publisher: { '@type': 'Organization'; name: string; url: string; logo: { '@type': 'ImageObject'; url: string } }
	image: string
	mainEntityOfPage: { '@type': 'WebPage'; '@id': string }
	url: string
}

export function postUrl(slug: string): string {
	return `${SITE_URL}/blog/${slug}`
}

export function articleSchema(post: BlogPost): ArticleSchema {
	const url = postUrl(post.slug)
	return {
		'@context': 'https://schema.org',
		'@type': 'Article',
		headline: post.title,
		description: post.description,
		datePublished: post.publishDate,
		dateModified: lastModified(post),
		author: { '@type': 'Person', name: post.author, url: 'https://willsmithte.com' },
		publisher: {
			'@type': 'Organization',
			name: SITE_NAME,
			url: SITE_URL,
			logo: { '@type': 'ImageObject', url: `${SITE_URL}/icons/apple-touch-icon.png` },
		},
		image: DEFAULT_OG_IMAGE.url,
		mainEntityOfPage: { '@type': 'WebPage', '@id': url },
		url,
	}
}
