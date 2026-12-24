import { test, expect, type Page } from '@playwright/test'
import { isBoardLoad, PROJECT_URL, reloadInPlace, signupFreshUser, waitForHydration } from '../utils/fixtures'

// Done loads its newest iterations first, and more when asked

const DAY = 24 * 60 * 60 * 1000
const cards = (page: Page) => page.locator('[data-column="done-column"] [data-story-number]')
const more = (page: Page) => page.getByRole('button', { name: /^Show \d+ more/ })
const card = (page: Page, n: number) => page.getByRole('button', { name: `Story: Shipped ${n}`, exact: true })

/** 600 stories accepted ten a day, "Shipped 1" the newest. Returns the project's id. */
async function setup(page: Page): Promise<string> {
	await signupFreshUser(page)
	await waitForHydration(page)
	const rows = Array.from({ length: 600 }, (_, i) => {
		const at = new Date(Date.now() - (30 + Math.floor(i / 10)) * DAY)
		const date = at.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' })
		return `${i + 1},Shipped ${i + 1},feature,accepted,1,"${date}"`
	})
	await page.getByLabel('Start from a Pivotal Tracker export').setInputFiles({
		name: 'long_done.csv',
		mimeType: 'text/csv',
		buffer: Buffer.from(['Id,Title,Type,Current State,Estimate,Accepted at', ...rows].join('\n')),
	})
	await page.getByRole('button', { name: 'Import 600 stories' }).click()
	await page.waitForURL(PROJECT_URL, { timeout: 30_000 })
	return new URL(page.url()).pathname.split('/').pop() ?? ''
}

async function openDone(page: Page, projectId: string, rest = ''): Promise<void> {
	await page.goto(`/tracker/${projectId}?view=done${rest}`)
	await waitForHydration(page)
}

test('Show more loads older iterations once, in place, and reload and Back keep them', async ({ page }) => {
	const projectId = await setup(page)
	await openDone(page, projectId)
	await expect(page.getByRole('button', { name: /^Done/ })).toHaveText(/Done\s*600/)
	const first = await cards(page).count()
	expect(first).toBeGreaterThanOrEqual(200)
	expect(first).toBeLessThan(400)
	await expect(more(page)).toHaveText(`Show 200 more of ${600 - first}`)

	// Held, so the second press lands while the first is on its way
	let loads = 0
	let release = () => {}
	const held = new Promise<void>(resolve => (release = resolve))
	await page.route(/\.data/, async route => {
		if (isBoardLoad(route.request())) {
			loads++
			await held
		}
		await route.continue()
	})
	await more(page).scrollIntoViewIfNeeded()
	const last = cards(page).last()
	const lastNumber = await last.getAttribute('data-story-number')
	const before = await last.boundingBox()
	await more(page).click()
	await expect(more(page)).toHaveAttribute('aria-disabled', 'true')
	await more(page).click({ force: true })
	release()
	await expect.poll(() => cards(page).count()).toBeGreaterThanOrEqual(400)
	expect(loads).toBe(1)
	await page.unroute(/\.data/)
	const second = await cards(page).count()
	const after = await page.locator(`[data-story-number="${lastNumber}"]`).boundingBox()
	expect(Math.abs((after?.y ?? 0) - (before?.y ?? 0))).toBeLessThan(2)

	// 200 past what was loaded, which depends on where the weeks fall
	await expect(page).toHaveURL(new RegExp(`show=${first + 200}$`))
	await reloadInPlace(page)
	await expect(cards(page)).toHaveCount(second)
	await page.goto('/tracker?list')
	await page.goBack()
	await waitForHydration(page)
	await expect(cards(page)).toHaveCount(second)

	// Closing a story opened before Show more keeps what it loaded
	await card(page, 5).click()
	await expect(card(page, 5).getByLabel('Story title')).toBeVisible()
	await more(page).click()
	await expect(cards(page)).toHaveCount(600)
	await expect(more(page)).toHaveCount(0)
	await page.keyboard.press('Escape')
	await expect(page).toHaveURL(new RegExp(`\\?view=done&show=${second + 200}$`))
	await expect(cards(page)).toHaveCount(600)
})

test('a failed Show more keeps the list and can be pressed again', async ({ page }) => {
	const projectId = await setup(page)
	await openDone(page, projectId)
	const first = await cards(page).count()
	let failing = true
	await page.route(/\.data/, route => (failing && isBoardLoad(route.request()) ? route.abort() : route.continue()))
	await more(page).click()
	await expect(more(page)).toHaveAttribute('aria-disabled', 'false')
	await expect(cards(page)).toHaveCount(first)
	failing = false
	await more(page).click()
	await expect.poll(() => cards(page).count()).toBeGreaterThanOrEqual(400)
})

test('a link to an old accepted story opens it below Show more, without loading the rest', async ({ page }) => {
	const projectId = await setup(page)
	const number = (n: number) => page.locator('[data-story-number]').filter({ has: card(page, n) })
	await page.goto(`/tracker/${projectId}?q=${encodeURIComponent('"Shipped 590" includedone:true')}`)
	await waitForHydration(page)
	await page.getByText('Shipped 590', { exact: true }).click()
	await expect(page).toHaveURL(/view=done&story=\d+$/)
	const link = new URL(page.url())
	await page.goto(`${link.pathname}?story=${link.searchParams.get('story')}`)
	await waitForHydration(page)
	await expect(card(page, 590).getByLabel('Story title')).toBeInViewport()
	await expect(page).toHaveURL(/view=done/)
	await expect(more(page)).toBeVisible()
	const count = await cards(page).count()
	expect(count).toBeLessThan(400)
	await expect(number(590)).toHaveCount(1)
	// Its iteration's points, not just its own
	await expect(page.locator('section').filter({ has: card(page, 590) })).toContainText(/[1-9]0 points/)
	await page.keyboard.press('Escape')
	await expect(card(page, 590).getByLabel('Story title')).toHaveCount(0)
	await expect(page).toHaveURL(/view=done$/)
})
