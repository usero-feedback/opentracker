import { test, expect } from '@playwright/test'
import { waitForHydration } from '../utils/fixtures'

test.describe('Home page and blog', () => {
	test('home page leads with the open source Pivotal Tracker and links the blog', async ({ page }) => {
		await page.goto('/')
		await waitForHydration(page)
		await expect(page.getByRole('heading', { level: 1 })).toHaveText(/The open source\s*Pivotal Tracker/)
		await expect(page).toHaveTitle('opentracker: open source Pivotal Tracker')
		await expect(page.locator('link[rel="canonical"]')).toHaveAttribute('href', 'https://tracker.usero.io/')
		await expect(page.locator('#home-signed-in-redirect')).toHaveCount(1)
		await expect(page.getByRole('link', { name: 'See the board we build opentracker on' })).toHaveAttribute(
			'href',
			'https://tracker.usero.io/tracker/cmxrh85e90001sp0d2fguli3g',
		)
		await page.getByRole('contentinfo').getByRole('link', { name: 'Blog' }).click()
		await expect(page).toHaveURL(/\/blog$/)
	})

	test('the backlog demo re-plans when velocity changes', async ({ page }) => {
		await page.goto('/')
		await waitForHydration(page)
		const lastWeek = page.getByText(/^Last story lands the week of/)
		await expect(lastWeek).toHaveText('Last story lands the week of 18 Jan.')
		await page.getByRole('button', { name: 'Lower velocity' }).click()
		await page.getByRole('button', { name: 'Lower velocity' }).click()
		await expect(lastWeek).not.toHaveText('Last story lands the week of 18 Jan.')
	})

	test('a post has article metadata and the blog index links to it', async ({ page }) => {
		await page.goto('/blog')
		await waitForHydration(page)
		await page
			.getByRole('link', { name: /Pivotal Tracker alternatives in 2026/ })
			.first()
			.click()
		await expect(page).toHaveURL(/\/blog\/pivotal-tracker-alternatives$/)
		await expect(page.getByRole('heading', { level: 1 })).toHaveText('Pivotal Tracker alternatives in 2026')
		await expect(page.locator('meta[property="og:site_name"]')).toHaveAttribute('content', 'opentracker')
		const jsonLd = await page.locator('script[type="application/ld+json"]').textContent()
		expect(jsonLd).toContain('"@type":"Article"')
	})

	test('the footer links the privacy policy', async ({ page }) => {
		await page.goto('/')
		await waitForHydration(page)
		await page.getByRole('contentinfo').getByRole('link', { name: 'Privacy' }).click()
		await expect(page).toHaveURL(/\/privacy$/)
		await expect(page.getByRole('heading', { level: 1 })).toHaveText('Privacy')
		await expect(page.locator('link[rel="canonical"]')).toHaveAttribute('href', 'https://tracker.usero.io/privacy')
	})

	test('the changelog says when it was last updated, newest week first, and is linked from the footer', async ({
		page,
		request,
	}) => {
		await page.goto('/blog')
		await waitForHydration(page)
		await page.getByRole('contentinfo').getByRole('link', { name: 'Changelog' }).click()
		await expect(page).toHaveURL(/\/changelog$/)
		await expect(page.getByRole('heading', { level: 1 })).toHaveText('Changelog')
		await expect(page.locator('link[rel="canonical"]')).toHaveAttribute('href', 'https://tracker.usero.io/changelog')

		const dates = await page.locator('main h3 time').evaluateAll(times => times.map(time => time.getAttribute('datetime')))
		expect(dates).toEqual([...dates].sort().reverse())
		await expect(page.locator('main p time').first()).toHaveAttribute('datetime', dates[0] ?? 'no entries')

		const rss = await request.get('/changelog/rss.xml')
		expect(rss.headers()['content-type']).toContain('application/rss+xml')
		expect(await rss.text()).toContain(`https://tracker.usero.io/changelog#${dates[0]}`)
		expect(await (await request.get('/sitemap.xml')).text()).toContain('<loc>https://tracker.usero.io/changelog</loc>')
	})

	test('sitemap, RSS and markdown variants are served', async ({ request }) => {
		const sitemap = await (await request.get('/sitemap.xml')).text()
		expect(sitemap).toContain('<loc>https://tracker.usero.io/blog/pivotal-tracker-alternatives</loc>')
		expect(sitemap).not.toContain('/login')
		const rss = await request.get('/blog/rss.xml')
		expect(rss.headers()['content-type']).toContain('application/rss+xml')
		const markdown = await request.get('/blog/pivotal-tracker-alternatives.md')
		expect(await markdown.text()).toMatch(/^# Pivotal Tracker alternatives in 2026/)
		expect((await request.get('/blog/no-such-post')).status()).toBe(404)
	})
})
