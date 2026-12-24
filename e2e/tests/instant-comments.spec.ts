import { expect, test, type Locator, type Page, type Request } from '@playwright/test'
import { z } from 'zod'
import { createApiKey, createProject, mcp, openBoard, reloadInPlace, signupFreshUser, waitForHydration } from '../utils/fixtures'

// A comment shows the moment it is posted, with its saving behind it

const card = (page: Page, title = 'Checkout'): Locator => page.getByRole('button', { name: `Story: ${title}`, exact: true })
const box = (page: Page): Locator => page.getByRole('textbox', { name: 'New comment' })
const list = (page: Page): Locator => page.getByLabel('Comments', { exact: true })
const rows = (page: Page): Locator => list(page).locator(':scope > div')
const Id = z.object({ id: z.string() })
const Saved = z.object({ comments: z.array(z.object({ content: z.string() })) })

async function setup(page: Page) {
	await signupFreshUser(page)
	const projectId = await createProject(page, `Comments ${Date.now()}`)
	const key = await createApiKey(page)
	const create = async (title: string) =>
		Id.parse(await mcp(page, key, 'create_story', { projectId, title, state: 'unstarted' })).id
	const storyId = await create('Checkout')
	await create('Refunds')
	await openBoard(page, projectId)
	await card(page).click()
	await expect(page.getByText('No comments yet')).toBeVisible()
	return {
		projectId,
		saved: async () => Saved.parse(await mcp(page, key, 'get_story', { projectId, storyId })).comments.map(c => c.content),
		agentSays: (content: string) => mcp(page, key, 'add_comment', { projectId, storyId, content }),
	}
}

const isPost = (r: Request) =>
	r.method() === 'POST' && (new URLSearchParams(r.postData() ?? '').get('json') ?? '').includes('"type":"addComment"')

type End = 'save' | 'refuse' | 'drop' | 'lose the answer'

/** Keeps each comment from the server, or with 'answer' only its answer from the page, until told how it ends. */
async function holdPosts(page: Page, hold: 'save' | 'answer' = 'save') {
	const ends: Array<(end: End) => void> = []
	await page.route(/\/tracker\/[^/]+\.data/, async route => {
		if (!isPost(route.request())) return route.fallback()
		const early = hold === 'answer' ? await route.fetch() : null
		const end = await new Promise<End>(resolve => ends.push(resolve))
		// The page may have gone meanwhile
		const finish = async () => {
			if (end === 'drop') return route.abort()
			// As if the story were gone
			if (end === 'refuse') {
				const json = JSON.stringify({ type: 'addComment', storyId: 'gone', content: 'x' })
				return route.fulfill({ response: await route.fetch({ postData: new URLSearchParams({ json }).toString() }) })
			}
			const response = early ?? (await route.fetch())
			return end === 'lose the answer' ? route.abort() : route.fulfill({ response })
		}
		await finish().catch(() => {})
	})
	return {
		/** How many are waiting or were let go */
		count: () => ends.length,
		end: async (nth: number, end: End) => {
			await expect.poll(() => ends.length).toBeGreaterThan(nth)
			ends[nth](end)
		},
	}
}

async function post(page: Page, text: string): Promise<void> {
	await box(page).fill(text)
	await box(page).press('ControlOrMeta+Enter')
}

const storedDrafts = (page: Page): Promise<string[]> =>
	page.evaluate(() => Object.keys(localStorage).filter(key => key.startsWith('draft:')))

const cardCount = (page: Page, title = 'Checkout'): Locator => card(page, title).locator('span:has(> svg.lucide-message-square)')

test('shows at once as it will be saved, with the box empty and focused, and once when it is', async ({ page }) => {
	const { saved } = await setup(page)
	const posts = await holdPosts(page)
	await box(page).fill('Looks **good**')
	await page.getByRole('button', { name: 'Comment', exact: true }).click()

	await expect(rows(page)).toHaveCount(1)
	await expect(rows(page)).toContainText('just now')
	await expect(rows(page).locator('strong')).toHaveText('good')
	await expect(box(page)).toHaveValue('')
	await expect(box(page)).toBeFocused()
	await expect(cardCount(page)).toHaveText('1')
	await expect(page.getByText('No comments yet')).toBeHidden()
	const before = await rows(page).innerText()
	expect(await saved()).toEqual([])
	// Closing waits its turn
	await expect(page.getByRole('button', { name: 'Close', exact: true })).toHaveAttribute('aria-disabled', 'true')

	await posts.end(0, 'save')
	await expect(page.getByRole('button', { name: 'Close', exact: true })).toHaveAttribute('aria-disabled', 'false')
	await expect.poll(() => storedDrafts(page)).toEqual([])
	await page.waitForTimeout(1_000)
	await expect(rows(page)).toHaveCount(1)
	expect(await rows(page).innerText()).toBe(before)
	await expect(cardCount(page)).toHaveText('1')
	expect(await saved()).toEqual(['Looks **good**'])
	await reloadInPlace(page)
	await expect(rows(page)).toHaveCount(1)
	expect(await rows(page).innerText()).toBe(before)
	await expect(box(page)).toHaveValue('')
})

for (const [end, error] of [
	['refuse', 'Story not found'],
	['drop', 'Not saved'],
] as const) {
	test(`goes back in the box, above what was typed since, after a save that ends in "${end}"`, async ({ page }) => {
		const { saved } = await setup(page)
		const posts = await holdPosts(page)
		await post(page, 'First thought')
		await expect(rows(page)).toHaveCount(1)
		await box(page).pressSequentially('Second one')
		await box(page).press('ArrowLeft')
		await posts.end(0, end)

		await expect(box(page)).toHaveValue('First thought\n\nSecond one')
		await expect(page.getByRole('alert').filter({ hasText: error })).toBeVisible()
		await expect(rows(page)).toHaveCount(0)
		await expect(cardCount(page)).toHaveCount(0)
		// The cursor is still where they were typing
		await expect(box(page)).toBeFocused()
		await page.keyboard.type('!')
		await expect(box(page)).toHaveValue('First thought\n\nSecond on!e')

		await box(page).press('ControlOrMeta+Enter')
		await posts.end(1, 'save')
		await expect.poll(saved).toEqual(['First thought\n\nSecond on!e'])
		await expect.poll(() => storedDrafts(page)).toEqual([])
		await expect(rows(page)).toHaveCount(1)
	})
}

test('two quick ones are saved in the order they were written', async ({ page }) => {
	const { saved } = await setup(page)
	const posts = await holdPosts(page)
	await post(page, 'One')
	await post(page, 'Two')
	await expect(rows(page)).toContainText(['One', 'Two'])
	await expect(cardCount(page)).toHaveText('2')
	await expect.poll(posts.count).toBe(1)
	await posts.end(0, 'save')
	await posts.end(1, 'save')
	await expect.poll(saved).toEqual(['One', 'Two'])
	await expect.poll(() => storedDrafts(page)).toEqual([])
	await expect(rows(page)).toContainText(['One', 'Two'])
	await expect(rows(page)).toHaveCount(2)
	await expect(cardCount(page)).toHaveText('2')
})

test('when the first of two fails both go back in the box, in order', async ({ page }) => {
	const { saved } = await setup(page)
	const posts = await holdPosts(page)
	await post(page, 'One')
	await post(page, 'Two')
	await posts.end(0, 'drop')
	await expect(box(page)).toHaveValue('One\n\nTwo')
	await expect(rows(page)).toHaveCount(0)
	expect(posts.count()).toBe(1)
	expect(await saved()).toEqual([])
})

test('is saved with its card closed and another story open, and no draft comes back', async ({ page }) => {
	const { saved } = await setup(page)
	const posts = await holdPosts(page)
	await post(page, 'One')
	await post(page, 'Two')
	await card(page, 'Refunds').click()
	await expect(page.getByText('No comments yet')).toBeVisible()
	await expect(cardCount(page)).toHaveText('2')
	await posts.end(0, 'save')
	await posts.end(1, 'save')
	await expect.poll(saved).toEqual(['One', 'Two'])
	await expect.poll(() => storedDrafts(page)).toEqual([])
	await card(page).click()
	await expect(rows(page)).toContainText(['One', 'Two'])
	await expect(rows(page)).toHaveCount(2)
	await expect(box(page)).toHaveValue('')
})

test('that failed with its card closed is in the box, with the error, when the story opens again', async ({ page }) => {
	await setup(page)
	const posts = await holdPosts(page)
	await post(page, 'Keep me')
	await box(page).fill('And me')
	await page.getByRole('button', { name: 'Collapse story' }).click()
	await expect(box(page)).toBeHidden()
	await posts.end(0, 'drop')
	await expect(page.locator('li[data-state="open"]').filter({ hasText: 'Not saved' })).toBeVisible()
	await card(page).click()
	await expect(box(page)).toHaveValue('Keep me\n\nAnd me')
	await expect(page.getByRole('alert').filter({ hasText: 'Not saved' })).toBeVisible()
	await expect(page.getByText('No comments yet')).toBeVisible()
})

test('is saved after the board is left, those waiting behind it too', async ({ page }) => {
	const { projectId, saved } = await setup(page)
	const posts = await holdPosts(page)
	await post(page, 'One')
	await post(page, 'Two')
	// Inside the app, so the page itself stays
	await page.locator('a[href^="/tracker"]:not([href*="story"])').filter({ visible: true }).first().click()
	await expect(page).not.toHaveURL(new RegExp(`/tracker/${projectId}(\\?|$)`))
	await posts.end(0, 'save')
	await posts.end(1, 'save')
	await expect.poll(saved).toEqual(['One', 'Two'])
	await expect.poll(() => storedDrafts(page)).toEqual([])
})

test('is in the box after a reload that came before it reached the server', async ({ page }) => {
	const { saved } = await setup(page)
	await holdPosts(page)
	await post(page, 'Never sent')
	await box(page).fill('Typed since')
	await reloadInPlace(page)
	await expect(box(page)).toHaveValue('Never sent\n\nTyped since')
	await expect(rows(page)).toHaveCount(0)
	expect(await saved()).toEqual([])
})

test('is only in the list after a reload that lost the answer', async ({ page }) => {
	const { saved } = await setup(page)
	await holdPosts(page, 'answer')
	await post(page, 'Saved after all')
	await expect.poll(saved).toEqual(['Saved after all'])
	await reloadInPlace(page)
	await expect(rows(page)).toHaveCount(1)
	await expect(box(page)).toHaveValue('')
	await expect.poll(() => storedDrafts(page)).toEqual([])
})

test('whose answer was lost leaves the box once the list has it', async ({ page }) => {
	const { saved, agentSays } = await setup(page)
	const posts = await holdPosts(page, 'answer')
	await post(page, 'Saved after all')
	await expect.poll(saved).toEqual(['Saved after all'])
	await box(page).fill('Typed since')
	await posts.end(0, 'lose the answer')
	// The live board brings the list, now or with the next change
	await agentSays('Hello')
	await expect(rows(page)).toContainText(['Saved after all', 'Hello'], { timeout: 15_000 })
	await expect(box(page)).toHaveValue('Typed since')
	await expect(rows(page)).toHaveCount(2)
	expect(await saved()).toEqual(['Saved after all', 'Hello'])
})

test('sent again after its answer was lost is saved once', async ({ page }) => {
	await page.routeWebSocket(/\/live$/, () => {})
	await signupFreshUser(page)
	const projectId = await createProject(page, `Again ${Date.now()}`)
	const key = await createApiKey(page)
	const { id: storyId } = Id.parse(await mcp(page, key, 'create_story', { projectId, title: 'Checkout', state: 'unstarted' }))
	await page.goto(`/tracker/${projectId}?story=1`)
	await waitForHydration(page)
	await expect(page.getByText('No comments yet')).toBeVisible()
	const posts = await holdPosts(page, 'answer')
	await post(page, 'Once')
	await posts.end(0, 'lose the answer')
	await expect(box(page)).toHaveValue('Once')
	await box(page).press('ControlOrMeta+Enter')
	await posts.end(1, 'save')
	await expect(page.getByRole('button', { name: 'Close', exact: true })).toHaveAttribute('aria-disabled', 'false')
	await expect(rows(page)).toHaveCount(1)
	await expect(cardCount(page)).toHaveText('1')
	expect(Saved.parse(await mcp(page, key, 'get_story', { projectId, storyId })).comments).toHaveLength(1)
})

test("an agent's comment that lands during the save shows with it, neither twice", async ({ page }) => {
	const { saved, agentSays } = await setup(page)
	const posts = await holdPosts(page, 'answer')
	await post(page, 'Mine')
	await expect.poll(saved).toEqual(['Mine'])
	await agentSays('From the agent')
	await page.waitForTimeout(1_000)
	await expect(rows(page).filter({ hasText: 'Mine' })).toHaveCount(1)
	await posts.end(0, 'save')
	await expect(rows(page)).toContainText(['Mine', 'From the agent'])
	await expect(rows(page)).toHaveCount(2)
	await expect(cardCount(page)).toHaveText('2')
	await page.waitForTimeout(1_000)
	await expect(rows(page)).toHaveCount(2)
})

test('on a slow computer still shows at once and only once', async ({ page, browserName }) => {
	test.skip(browserName !== 'chromium', 'only Chromium can slow the processor down')
	test.setTimeout(90_000)
	const { saved } = await setup(page)
	const cdp = await page.context().newCDPSession(page)
	await cdp.send('Emulation.setCPUThrottlingRate', { rate: 6 })
	for (const text of ['One', 'Two', 'Three']) await post(page, text)
	await expect(rows(page)).toContainText(['One', 'Two', 'Three'])
	await expect.poll(saved).toEqual(['One', 'Two', 'Three'])
	await expect.poll(() => storedDrafts(page)).toEqual([])
	await expect(rows(page)).toHaveCount(3)
	await expect(cardCount(page)).toHaveText('3')
	await expect(box(page)).toHaveValue('')
})
