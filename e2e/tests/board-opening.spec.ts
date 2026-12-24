import { test, expect, type Page, type Request } from '@playwright/test'
import { createApiKey, createProject, mcp, signupFreshUser, waitForHydration } from '../utils/fixtures'

const isBoardData =
	(projectId: string) =>
	(r: Request): boolean =>
		new URL(r.url()).pathname === `/tracker/${projectId}.data`

const frame = (page: Page) => page.getByTestId('opening')
const card = (page: Page, projectId: string) => page.locator(`a[href="/tracker/${projectId}"]`).first()
const story = (page: Page, title: string) => page.getByRole('button', { name: `Story: ${title}` })

// Two projects, or /tracker opens the only one
async function twoProjects(page: Page): Promise<{ shopId: string; siteId: string; key: string }> {
	await signupFreshUser(page)
	const shopId = await createProject(page, 'Shop')
	const siteId = await createProject(page, 'Website')
	const key = await createApiKey(page)
	await mcp(page, key, 'create_story', { projectId: shopId, title: 'Pay by card', state: 'started' })
	return { shopId, siteId, key }
}

async function openProjects(page: Page): Promise<void> {
	await page.goto('/tracker?list')
	await waitForHydration(page)
}

/** Holds back this page's data until released, and counts how often it was asked for. */
async function holdData(page: Page, path: string) {
	let release = () => {}
	const released = new Promise<void>(resolve => (release = resolve))
	const held = { asked: 0, release }
	await page.route(
		url => url.pathname === `${path}.data`,
		async route => {
			held.asked++
			await released
			// The page may have moved on
			await route.continue().catch(() => {})
		},
	)
	return held
}

test.describe('opening a board', () => {
	test.setTimeout(120_000)

	test('a slow board shows its frame until it arrives, from a project, a story and the keyboard', async ({ page, context }) => {
		const { shopId } = await twoProjects(page)
		await openProjects(page)
		const held = await holdData(page, `/tracker/${shopId}`)

		// A new tab changes nothing here
		const [tab] = await Promise.all([context.waitForEvent('page'), card(page, shopId).click({ modifiers: ['ControlOrMeta'] })])
		await tab.close()
		await expect(page.getByText('Opening Shop')).toHaveCount(0)
		await page.waitForTimeout(300)
		await expect(frame(page)).toHaveCount(0)

		await card(page, shopId).press('Enter')
		await expect(page.getByRole('status').filter({ hasText: 'Opening Shop' })).toHaveCount(1)
		await expect(frame(page).getByRole('link', { name: 'Shop' })).toBeVisible()
		await expect(page).toHaveURL('/tracker?list')

		// The frame's way back still works
		await frame(page).getByRole('link', { name: 'Shop' }).click()
		await expect(frame(page)).toHaveCount(0)
		await expect(page.getByRole('heading', { name: 'Your Projects' })).toBeVisible()

		await page.getByRole('region', { name: 'My work' }).getByRole('link', { name: 'Pay by card' }).click()
		await expect(frame(page)).toBeVisible()
		held.release()
		await expect(page).toHaveURL(`/tracker/${shopId}?story=1`)
		await expect(story(page, 'Pay by card')).toBeVisible()
		await expect(frame(page)).toHaveCount(0)
	})

	test('a board loaded on hover opens without asking again', async ({ page }) => {
		const { shopId, siteId } = await twoProjects(page)
		await openProjects(page)
		const asked: string[] = []
		page.on('request', r => {
			if (r.url().includes('.data')) asked.push(new URL(r.url()).pathname)
		})

		// Only passing over
		await card(page, siteId).hover()
		await page.mouse.move(0, 0)
		await page.waitForTimeout(300)
		expect(asked).toEqual([])

		const loaded = page.waitForEvent('requestfinished', isBoardData(shopId))
		await card(page, shopId).hover()
		await loaded
		// Holds the catch-up reload too, so the board on screen can only be the early one
		const held = await holdData(page, `/tracker/${shopId}`)
		await card(page, shopId).click()
		await expect(story(page, 'Pay by card')).toBeVisible()
		expect(asked.filter(path => path !== `/tracker/${shopId}.data`)).toEqual([])
		held.release()
	})

	test('a change made between loading early and opening still shows', async ({ page }) => {
		const { shopId, key } = await twoProjects(page)
		await openProjects(page)
		const loaded = page.waitForEvent('requestfinished', isBoardData(shopId))
		await card(page, shopId).hover()
		await loaded
		await mcp(page, key, 'create_story', { projectId: shopId, title: 'Refund an order', state: 'started' })
		await card(page, shopId).click()
		await expect(page).toHaveURL(`/tracker/${shopId}`)
		await expect(story(page, 'Refund an order')).toBeVisible()
	})

	test('a load that fails on hover is silent, and the click loads the board', async ({ page }) => {
		const { shopId } = await twoProjects(page)
		await openProjects(page)
		await page.route(
			url => url.pathname === `/tracker/${shopId}.data`,
			route => route.abort(),
			{ times: 1 },
		)
		const failed = page.waitForEvent('requestfailed', isBoardData(shopId))
		await card(page, shopId).hover()
		await failed
		await expect(page.getByRole('heading', { name: 'Your Projects' })).toBeVisible()
		await card(page, shopId).click()
		await expect(story(page, 'Pay by card')).toBeVisible()
	})

	test('the way back to the projects shows their page while it loads', async ({ page }) => {
		const { shopId } = await twoProjects(page)
		await page.goto(`/tracker/${shopId}`)
		await waitForHydration(page)
		const held = await holdData(page, '/tracker')
		await page.getByRole('link', { name: 'Shop' }).click()
		await expect(page.getByRole('status').filter({ hasText: 'Opening your projects' })).toHaveCount(1)
		await expect(frame(page).getByRole('heading', { name: 'Your Projects' })).toBeVisible()
		held.release()
		await expect(page).toHaveURL('/tracker?list')
		await expect(card(page, shopId)).toBeVisible()
		await expect(frame(page)).toHaveCount(0)
	})
})
