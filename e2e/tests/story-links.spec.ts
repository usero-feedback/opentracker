import { test, expect, type Locator, type Page } from '@playwright/test'
import { z } from 'zod'
import {
	boardActionSaved,
	createApiKey,
	createProject,
	mcp,
	openBoard,
	PROJECT_URL,
	reloadInPlace,
	signupFreshUser,
	waitForHydration,
} from '../utils/fixtures'

// Back closes what you opened, and a story link always opens its story (round 3 audit, B3 and B6)

const story = (page: Page, title: string): Locator => page.getByRole('button', { name: `Story: ${title}`, exact: true })
const close = (page: Page): Locator => page.getByRole('button', { name: 'Collapse story' })
const Created = z.object({ id: z.string(), number: z.number() })

async function setup(page: Page) {
	await signupFreshUser(page)
	const projectId = await createProject(page, `Links ${Date.now()}`)
	await waitForHydration(page)
	const key = await createApiKey(page)
	const create = async (title: string, fields: Record<string, unknown> = {}) =>
		Created.parse(await mcp(page, key, 'create_story', { projectId, title, type: 'chore', ...fields }))
	return { projectId, key, create }
}

async function follow(page: Page, projectId: string, story: number | string): Promise<void> {
	await page.goto(`/tracker/${projectId}?story=${story}`)
	await waitForHydration(page)
}

async function expectOpen(page: Page, title: string): Promise<void> {
	const card = story(page, title)
	await expect(card.getByRole('button', { name: 'Collapse story' })).toBeVisible()
	await expect(card.getByLabel('Story title')).toBeInViewport({ ratio: 1 })
	// Nothing sticky lies over the title
	await expect
		.poll(() =>
			card.getByLabel('Story title').evaluate(el => {
				const box = el.getBoundingClientRect()
				return el.contains(document.elementFromPoint(box.x + 8, box.y + box.height / 2))
			}),
		)
		.toBe(true)
}

test.describe('Back', () => {
	test('closes the open story, however many were looked at, then leaves the board', async ({ page }) => {
		const { projectId, create } = await setup(page)
		await create('First')
		await create('Second')
		await page.goto('/tracker?list')
		await waitForHydration(page)
		await page.locator(`a[href="/tracker/${projectId}"]`).first().click()
		await story(page, 'First').click()
		await expect(page).toHaveURL(/\?story=1$/)
		await story(page, 'Second').click()
		await expect(story(page, 'Second').getByLabel('Story title')).toBeVisible()
		await page.goBack()
		await expect(close(page)).toHaveCount(0)
		await expect(page).toHaveURL(new RegExp(`/tracker/${projectId}$`))
		await page.goForward()
		await expect(story(page, 'Second').getByLabel('Story title')).toBeVisible()
		await page.goBack()
		await page.goBack()
		await expect(page).toHaveURL(/\/tracker\?list$/)
	})

	test('closing a story with X or Esc leaves no extra step behind', async ({ page }) => {
		const { projectId, create } = await setup(page)
		await create('Only')
		await page.goto('/tracker?list')
		await waitForHydration(page)
		await page.locator(`a[href="/tracker/${projectId}"]`).first().click()
		await story(page, 'Only').click()
		await close(page).click()
		await expect(close(page)).toHaveCount(0)
		await story(page, 'Only').click()
		await expect(close(page)).toBeVisible()
		await page.keyboard.press('Escape')
		await page.keyboard.press('Escape')
		await expect(close(page)).toHaveCount(0)
		await expect(page).toHaveURL(new RegExp(`/tracker/${projectId}$`))
		await page.goBack()
		await expect(page).toHaveURL(/\/tracker\?list$/)
	})

	// The router tells React a story's step has landed a moment late, longer on a slow machine; these act in that moment
	const onLanding = (page: Page, act: 'press Esc twice' | 'open Second') =>
		page.evaluate(act => {
			const pushState = history.pushState.bind(history)
			history.pushState = (...step) => {
				history.pushState = pushState
				pushState(...step)
				queueMicrotask(() => {
					if (act === 'open Second') return document.querySelector<HTMLElement>('[aria-label="Story: Second"]')?.click()
					for (let i = 0; i < 2; i++) {
						document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
					}
				})
			}
		}, act)

	test('a story closed the moment it opens leaves no extra step behind', async ({ page }) => {
		const { projectId, create } = await setup(page)
		await create('Only')
		await page.goto('/tracker?list')
		await waitForHydration(page)
		await page.locator(`a[href="/tracker/${projectId}"]`).first().click()
		await expect(story(page, 'Only')).toBeVisible()
		await onLanding(page, 'press Esc twice')
		await story(page, 'Only').click()
		await expect(close(page)).toHaveCount(0)
		await expect(page).toHaveURL(new RegExp(`/tracker/${projectId}$`))
		await page.goBack()
		await expect(page).toHaveURL(/\/tracker\?list$/)
	})

	test('a second story opened the moment the first does is still one step back', async ({ page }) => {
		const { projectId, create } = await setup(page)
		await create('First')
		await create('Second')
		await page.goto('/tracker?list')
		await waitForHydration(page)
		await page.locator(`a[href="/tracker/${projectId}"]`).first().click()
		await expect(story(page, 'Second')).toBeVisible()
		await onLanding(page, 'open Second')
		await story(page, 'First').click()
		await expect(story(page, 'Second').getByLabel('Story title')).toBeVisible()
		await expect(page).toHaveURL(/\?story=2$/)
		await close(page).click()
		await expect(page).toHaveURL(new RegExp(`/tracker/${projectId}$`))
		await page.goBack()
		await expect(page).toHaveURL(/\/tracker\?list$/)
	})

	test('a story opened while Back is still loading the page before keeps its view', async ({ page }) => {
		const { projectId, create } = await setup(page)
		await create('Later')
		await page.goto('/tracker?list')
		await waitForHydration(page)
		await page.locator(`a[href="/tracker/${projectId}"]`).first().click()
		await page
			.getByRole('link', { name: 'Icebox' })
			.or(page.getByRole('button', { name: 'Icebox' }))
			.first()
			.click()
		await expect(page).toHaveURL(/\?view=icebox$/)
		let release = () => {}
		const held = new Promise<void>(resolve => (release = resolve))
		await page.route(/\/tracker(\/_)?\.data/, async route => {
			await held
			await route.continue().catch(() => {})
		})
		await page.goBack()
		await expect(page).toHaveURL(/\/tracker\?list$/)
		await story(page, 'Later').click()
		release()
		await expect(page).toHaveURL(new RegExp(`/tracker/${projectId}\\?view=icebox&story=1$`))
	})

	test('closing a story puts the focus back on its card, unless something else has it', async ({ page }) => {
		const { projectId, create } = await setup(page)
		await create('First')
		await create('Second')
		await create('Mine', { state: 'started', owners: ['me'] })
		await openBoard(page, projectId)
		const first = story(page, 'First')

		await first.focus()
		await page.keyboard.press('Enter')
		await first.getByRole('button', { name: 'Copy link to story' }).focus()
		await page.keyboard.press('Escape')
		await expect(close(page)).toHaveCount(0)
		await expect(first).toBeFocused()

		// Esc in the title undoes the edit first, then closes
		await page.keyboard.press('Enter')
		await first.getByLabel('Story title').focus()
		await page.keyboard.press('Escape')
		await expect(close(page)).toBeVisible()
		await page.keyboard.press('Escape')
		await expect(first).toBeFocused()

		// Back and the X close it too
		await page.keyboard.press('Enter')
		await close(page).focus()
		await page.goBack()
		await expect(first).toBeFocused()
		await page.keyboard.press('Enter')
		await close(page).press('Enter')
		await expect(first).toBeFocused()

		await page.keyboard.press('Enter')
		await expect(close(page)).toBeVisible()
		await story(page, 'Second').focus()
		await page.keyboard.press('Enter')
		await expect(story(page, 'Second').getByLabel('Story title')).toBeVisible()
		await expect(story(page, 'Second')).toBeFocused()

		// Opened in My work, it goes back to the card there
		await page.goto(`/tracker/${projectId}?view=mine`)
		await waitForHydration(page)
		await story(page, 'Mine').focus()
		await page.keyboard.press('Enter')
		await expect(page).not.toHaveURL(/view=mine/)
		await close(page).focus()
		await page.keyboard.press('Escape')
		await expect(page).toHaveURL(/view=mine/)
		await expect(story(page, 'Mine')).toBeFocused()
	})

	test('closing a story leaves the board where the person scrolled to, unless the story is what they were reading', async ({
		page,
	}) => {
		test.setTimeout(60_000)
		const { projectId, create } = await setup(page)
		await create('Top', { description: Array.from({ length: 80 }, (_, i) => `Line ${i}`).join('\n\n') })
		for (let i = 0; i < 40; i++) await create(`Filler ${i}`)
		await openBoard(page, projectId)
		const top = story(page, 'Top')
		const scroller = page.locator('.overflow-y-auto').filter({ has: page.locator('[data-column="icebox-column"]') })
		const scrollTo = (y: number) => scroller.evaluate((el, y) => el.scrollTo(0, y), y)

		await top.focus()
		await page.keyboard.press('Enter')
		await expect(close(page)).toBeVisible()
		await scrollTo(1200)
		await page.keyboard.press('Escape')
		await expect(top).toBeFocused()
		await expect(top).toBeInViewport()

		await page.keyboard.press('Enter')
		await expect(close(page)).toBeVisible()
		await scrollTo(100_000)
		await expect(story(page, 'Filler 39')).toBeInViewport()
		await page.keyboard.press('Escape')
		await expect(top).toBeFocused()
		await page.waitForTimeout(300)
		await expect(story(page, 'Filler 39')).toBeInViewport()
	})

	test('comments that come late leave the stories someone has scrolled on to where they are', async ({ page }) => {
		const { projectId, create } = await setup(page)
		await create('Top')
		for (let i = 0; i < 40; i++) await create(`Filler ${i}`)
		let release = () => {}
		const held = new Promise<void>(resolve => (release = resolve))
		await page.route(/\/comments\.data/, async route => {
			await held
			await route.continue()
		})
		await openBoard(page, projectId)
		await story(page, 'Top').click()
		await expect(page.getByText('Loading comments...')).toBeVisible()
		const last = story(page, 'Filler 39')
		const scroller = page.locator('.overflow-y-auto').filter({ has: page.locator('[data-column="icebox-column"]') })
		await scroller.evaluate(el => el.scrollTo(0, el.scrollHeight))
		await expect(last).toBeInViewport()
		const before = await last.boundingBox()
		release()
		await expect(page.getByText('No comments yet')).toBeAttached()
		await page.waitForTimeout(300)
		expect(Math.abs(((await last.boundingBox())?.y ?? 0) - (before?.y ?? -999))).toBeLessThanOrEqual(1)
	})

	test('from a story opened in My work goes back to My work, and a reload keeps both', async ({ page }) => {
		const { projectId, create } = await setup(page)
		await create('Mine', { state: 'started' })
		await openBoard(page, projectId)
		await page.getByRole('button', { name: /^My work/ }).click()
		await story(page, 'Mine').click()
		await expect(close(page)).toBeVisible()
		await reloadInPlace(page)
		await expect(close(page)).toBeVisible()
		await page.goBack()
		await expect(page.getByRole('heading', { name: 'My work' })).toBeVisible()
	})
})

test.describe('Story links', () => {
	test('open an accepted story in Done, from this iteration or an old one', async ({ page }) => {
		const { projectId, key, create } = await setup(page)
		const { id, number } = await create('Shipped', { state: 'started' })
		await mcp(page, key, 'update_story', { projectId, storyId: id, state: 'accepted' })
		for (let i = 1; i <= 12; i++) {
			const newer = await create(`Later ${i}`, { state: 'started' })
			await mcp(page, key, 'update_story', { projectId, storyId: newer.id, state: 'accepted' })
		}
		for (const link of [number, id]) {
			await follow(page, projectId, link)
			await expectOpen(page, 'Shipped')
			await expect(page).toHaveURL(new RegExp(`view=done&story=${number}$`))
		}
		// An open story that is accepted stays where it is
		const { id: next } = await create('Open now', { state: 'started' })
		await openBoard(page, projectId)
		await story(page, 'Open now').click()
		await mcp(page, key, 'update_story', { projectId, storyId: next, state: 'accepted' })
		await expect(page.getByRole('combobox', { name: 'State' })).toHaveText('Accepted', { timeout: 5_000 })
		await expect(page.getByRole('textbox', { name: 'Add a story to Current' })).toBeVisible()
	})

	test('open an icebox story on a phone, where the Icebox is another tab', async ({ page }) => {
		const { projectId, create } = await setup(page)
		await create('Planned', { state: 'unstarted' })
		const { number } = await create('Frozen')
		await page.setViewportSize({ width: 390, height: 844 })
		await follow(page, projectId, number)
		await expectOpen(page, 'Frozen')
	})

	test('open a story in the current iteration with its title below the sticky header', async ({ page }) => {
		const { projectId, create } = await setup(page)
		for (let i = 1; i <= 30; i++) await create(`Filler ${i}`, { state: 'unstarted' })
		await follow(page, projectId, 20)
		// Long enough for any scrolling to settle
		await page.waitForTimeout(1_500)
		await expectOpen(page, 'Filler 20')
	})

	test('open a story in a far off iteration or deep in the Icebox, past the Show more cut', async ({ page }) => {
		await signupFreshUser(page)
		await waitForHydration(page)
		const rows = Array.from({ length: 215 }, (_, i) => [
			`${i + 1},Backlog ${i + 1},feature,unstarted,2`,
			`${i + 1001},Frozen ${i + 1},feature,unscheduled,2`,
		]).flat()
		await page.getByLabel('Start from a Pivotal Tracker export').setInputFiles({
			name: 'long_board.csv',
			mimeType: 'text/csv',
			buffer: Buffer.from(['Id,Title,Type,Current State,Estimate', ...rows].join('\n')),
		})
		await page.getByRole('button', { name: 'Import 430 stories' }).click()
		await page.waitForURL(PROJECT_URL, { timeout: 30_000 })
		const projectId = new URL(page.url()).pathname.split('/').pop() ?? ''
		const key = await createApiKey(page)
		const Found = z.object({ stories: z.array(z.object({ title: z.string(), number: z.number() })) })
		for (const title of ['Backlog 215', 'Frozen 215']) {
			const found = Found.parse(await mcp(page, key, 'list_stories', { projectId, search: title }))
			await follow(page, projectId, found.stories[0].number)
			await expectOpen(page, title)
		}
	})

	test('say in one line that a story was deleted or moved, or never existed', async ({ page }) => {
		const { projectId, create } = await setup(page)
		const { number } = await create('Short lived')
		await create('Still here')
		await openBoard(page, projectId)
		await story(page, 'Short lived').click()
		page.once('dialog', dialog => dialog.accept())
		const deleted = boardActionSaved(page, 'delete')
		await page.getByRole('button', { name: 'Delete story' }).click()
		await deleted
		await expect(story(page, 'Short lived')).toHaveCount(0)
		await expect(page.getByText(/was deleted or moved/)).toHaveCount(0)

		await follow(page, projectId, number)
		await expect(page.getByText(`TR-${number} was deleted or moved to another project.`)).toBeVisible()
		await expect(story(page, 'Still here')).toBeVisible()
		await page.getByRole('button', { name: 'Dismiss' }).click()
		await expect(page.getByText(/was deleted or moved/)).toHaveCount(0)
		await follow(page, projectId, 99999999999)
		await expect(page.getByText('There is no TR-99999999999 in this project.')).toBeVisible()
	})
})
