import { test, expect, type Page, type Request } from '@playwright/test'
import { z } from 'zod'
import {
	boardActionSaved,
	createApiKey,
	createProject,
	fillAuthForm,
	mcp,
	signupFreshUser,
	waitForHydration,
} from '../utils/fixtures'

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

/** Watches every change to the page; answers whether the board ever had this story, or ever lacked it. */
function watchFor(page: Page, title: string, present: boolean): () => Promise<boolean> {
	const watching = page.evaluate(
		([selector, present]) => {
			// On window: an error page replaces <html>, and a new document has neither
			const watch = { seen: false }
			Object.assign(window, { watch })
			const check = () => {
				if ((document.querySelector(selector) !== null) === present) watch.seen = true
			}
			check()
			new MutationObserver(check).observe(document, { childList: true, subtree: true })
		},
		[`[aria-label="Story: ${title}"]`, present] as const,
	)
	return async () => {
		await watching
		const watch: unknown = await page.evaluate(() => ('watch' in window ? window.watch : null))
		// Throws if the page was loaded afresh, which would forget the board anyway and prove nothing
		return z.object({ seen: z.boolean() }).parse(watch).seen
	}
}

test.describe('logging out', () => {
	test.setTimeout(120_000)

	// Board, projects, hover, log out. The clock stands still, so what was loaded early never gets too old
	async function logOutAfterHover(page: Page, shopId: string, whileHovering: () => Promise<unknown>) {
		await page.goto(`/tracker/${shopId}`)
		await waitForHydration(page)
		await expect(story(page, 'Pay by card')).toBeVisible()
		await page.getByRole('link', { name: 'Shop' }).click()
		await expect(card(page, shopId)).toBeVisible()
		await page.evaluate(() => {
			const now = Date.now()
			Date.now = () => now
		})
		const loading = whileHovering()
		await card(page, shopId).hover()
		await loading
		await page.getByRole('button', { name: 'Log out' }).click()
		await expect(page).toHaveURL('/')
	}

	test('Back never shows the board that was loading early', async ({ page }) => {
		const { shopId } = await twoProjects(page)
		await logOutAfterHover(page, shopId, () => page.waitForEvent('requestfinished', isBoardData(shopId)))
		const shown = watchFor(page, 'Pay by card', true)
		await page.goBack()
		await page.goBack()
		await expect(page).toHaveURL(/\/login/)
		expect(await shown()).toBe(false)
	})

	test('nor one that lands after it', async ({ page }) => {
		const { shopId } = await twoProjects(page)
		let land = () => {}
		await logOutAfterHover(page, shopId, () => {
			const landing = new Promise<void>(resolve => (land = resolve))
			return new Promise<void>((resolve, reject) => {
				page
					.route(
						url => url.pathname === `/tracker/${shopId}.data`,
						async route => {
							const response = await route.fetch()
							resolve()
							await landing
							// Logging out has cancelled it
							await route.fulfill({ response }).catch(() => {})
						},
						{ times: 1 },
					)
					.catch(reject)
			})
		})
		const shown = watchFor(page, 'Pay by card', true)
		await page.goBack()
		await page.goBack()
		land()
		await expect(page).toHaveURL(/\/login/)
		expect(await shown()).toBe(false)
	})

	test('nor does the next person to log in on the same tab see it', async ({ page, browser }) => {
		const other = await browser.newPage({ baseURL: test.info().project.use.baseURL })
		const { email, password } = await signupFreshUser(other)
		await other.close()
		const { shopId } = await twoProjects(page)
		await logOutAfterHover(page, shopId, () => page.waitForEvent('requestfinished', isBoardData(shopId)))
		const shown = watchFor(page, 'Pay by card', true)
		await page.getByRole('link', { name: 'Log in' }).first().click()
		await fillAuthForm(page, email, password)
		await page.getByRole('button', { name: 'Log In' }).click()
		await page.waitForURL('/tracker/new')
		// Past the login, home and projects pages
		await page.evaluate(() => history.go(-4))
		await expect(page).toHaveURL(`/tracker/${shopId}`)
		await expect(page.getByRole('heading', { name: /not found/i })).toBeVisible()
		expect(await shown()).toBe(false)
	})
})

test.describe('on a phone', () => {
	test.setTimeout(120_000)
	test.use({ viewport: { width: 390, height: 500 }, hasTouch: true })

	test('a finger on a card loads nothing until it taps, and the frame’s header leads back', async ({ page }) => {
		const { shopId } = await twoProjects(page)
		await openProjects(page)
		const held = await holdData(page, `/tracker/${shopId}`)
		await card(page, shopId).scrollIntoViewIfNeeded()
		for (const type of ['pointerover', 'pointerdown', 'touchstart'])
			await card(page, shopId).dispatchEvent(type, { pointerType: 'touch', button: 0, isPrimary: true })
		await page.waitForTimeout(400)
		expect(held.asked).toBe(0)

		const scrolled = await page.evaluate(() => window.scrollY)
		expect(scrolled).toBeGreaterThan(0)
		await card(page, shopId).tap()
		await frame(page).getByRole('link', { name: 'Shop' }).tap()
		await expect(frame(page)).toHaveCount(0)
		await expect(page).toHaveURL('/tracker?list')
		await expect(card(page, shopId)).toBeInViewport()
		expect(await page.evaluate(() => window.scrollY)).toBe(scrolled)
		expect(held.asked).toBe(1)
		held.release()
	})
})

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

	test('stories in one project share a load, and the one clicked opens', async ({ page }) => {
		const { shopId, key } = await twoProjects(page)
		await mcp(page, key, 'create_story', { projectId: shopId, title: 'Refund an order', state: 'started' })
		await openProjects(page)
		let asked = 0
		page.on('request', r => {
			if (isBoardData(shopId)(r)) asked++
		})
		const work = page.getByRole('region', { name: 'My work' })
		const loaded = page.waitForEvent('requestfinished', isBoardData(shopId))
		await work.getByRole('link', { name: 'Pay by card' }).hover()
		await loaded
		await work.getByRole('link', { name: 'Refund an order' }).hover()
		await page.waitForTimeout(300)
		expect(asked).toBe(1)
		const held = await holdData(page, `/tracker/${shopId}`)
		await work.getByRole('link', { name: 'Refund an order' }).click()
		await expect(page).toHaveURL(`/tracker/${shopId}?story=2`)
		await expect(page.getByRole('button', { name: 'Collapse story' })).toBeVisible()
		held.release()
	})

	test('a story added while the board catches up stays on it', async ({ page }) => {
		const { shopId } = await twoProjects(page)
		await openProjects(page)
		const loaded = page.waitForEvent('requestfinished', isBoardData(shopId))
		await card(page, shopId).hover()
		await loaded

		// The catch-up is answered now, before the story, but lands last
		let land = () => {}
		const landing = new Promise<void>(resolve => (land = resolve))
		let caughtUp = () => {}
		const catchUp = new Promise<void>(resolve => (caughtUp = resolve))
		await page.route(
			url => url.pathname === `/tracker/${shopId}.data`,
			async route => {
				const response = await route.fetch()
				caughtUp()
				await landing
				await route.fulfill({ response })
			},
			{ times: 1 },
		)
		await card(page, shopId).click()
		await catchUp
		const saved = boardActionSaved(page, 'create')
		await page.getByRole('textbox', { name: 'Add a story to Current' }).fill('Refund an order')
		await page.keyboard.press('Enter')
		await saved
		await expect(story(page, 'Refund an order')).toBeVisible()
		await page.waitForTimeout(300)

		const gone = watchFor(page, 'Refund an order', false)
		land()
		await page.waitForTimeout(1500)
		expect(await gone()).toBe(false)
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
