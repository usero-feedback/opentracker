import { describe, expect, it } from 'vitest'
import {
	checkPrerenderedHtml,
	headerRuleFor,
	HEADERS_BEGIN,
	htmlFileFor,
	isStampedHtml,
	routesFromSitemap,
	stampHtml,
	stripHeadersBlock,
	withHeadersBlock,
} from './lib.mjs'

describe('prerender lib', () => {
	it('reads our paths from the sitemap', () => {
		const xml = `<urlset><url><loc>https://tracker.usero.io/</loc></url><url><loc>https://tracker.usero.io/blog/a-post</loc></url>
			<url><loc>https://example.com/other</loc></url><url><loc>https://tracker.usero.io/</loc></url></urlset>`
		expect(routesFromSitemap(xml)).toEqual(['/', '/blog/a-post'])
	})

	it('maps routes to files and refuses odd ones', () => {
		expect(htmlFileFor('/')).toBe('index.html')
		expect(htmlFileFor('/blog')).toBe('blog.html')
		expect(htmlFileFor('/blog/a-post')).toBe('blog/a-post.html')
		expect(() => htmlFileFor("/blog/how's-it")).toThrow()
	})

	it('groups header rules by section', () => {
		expect(headerRuleFor('/')).toBe('/')
		expect(headerRuleFor('/blog')).toBe('/blog')
		expect(headerRuleFor('/blog/a')).toBe('/blog/*')
	})

	it('rewrites its own _headers block and keeps the rest', () => {
		const base = '/assets/*\n  Cache-Control: immutable\n'
		const once = withHeadersBlock(base, ['/', '/blog', '/blog/a', '/blog/b'], 'T1')
		const twice = withHeadersBlock(once, ['/'], 'T2')
		expect(once.split(HEADERS_BEGIN)).toHaveLength(2)
		expect(once).toContain('/blog/*\n')
		expect(twice).not.toContain('T1')
		expect(stripHeadersBlock(twice)).toBe(base)
	})

	it('stamps after the doctype and recognises its own files', () => {
		const html = stampHtml('<!DOCTYPE html><html></html>', '2026-12-17T00:00:00.000Z')
		expect(isStampedHtml(html.slice(0, 64))).toBe(true)
		expect(isStampedHtml('<!DOCTYPE html><html>')).toBe(false)
	})

	it('accepts a good home page and names what is wrong with a bad one', () => {
		const good = [
			'<!DOCTYPE html><html><head><script id="home-signed-in-redirect">x</script>',
			'<meta property="og:site_name" content="opentracker"/>',
			'<link rel="canonical" href="https://tracker.usero.io/"/><link rel="stylesheet" href="/assets/root-1.css"/>',
			"<script>gtag('config', 'G-1', {})</script></head><body><script>window.__reactRouterContext = {}</script></body></html>",
		].join('')
		const expected = { route: '/', renderHost: '127.0.0.1:9', gaId: 'G-1', cfWebAnalyticsToken: null }
		expect(checkPrerenderedHtml(good, expected, () => true)).toEqual([])
		const bad = good.replace('https://tracker.usero.io/', 'http://127.0.0.1:9/')
		expect(checkPrerenderedHtml(bad, expected, () => false)).toEqual(
			expect.arrayContaining(['contains a local URL', 'canonical is http://127.0.0.1:9/', '/assets/root-1.css is not in build/client']),
		)
		expect(checkPrerenderedHtml(good, { ...expected, route: '/blog' }, () => true)).toContain(
			'home redirect script missing, late, or on the wrong page',
		)
	})
})
