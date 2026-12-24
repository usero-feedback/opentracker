import { expect, test, type Page } from '@playwright/test'
import { z } from 'zod'
import { boardActionSaved, createApiKey, createProject, isBoardLoad, mcp, openBoard, signupFreshUser } from '../utils/fixtures'

const Created = z.object({ id: z.string(), number: z.number() })
const UNDO = 'ControlOrMeta+z'

const card = (page: Page, title: string) => page.getByRole('button', { name: `Story: ${title}` })
const button = (page: Page, title: string, name: string) => card(page, title).getByRole('button', { name })
const message = (page: Page, text: string) => page.locator('li[data-state="open"]').filter({ hasText: text })
const titles = (page: Page) =>
	page.locator('[data-story-number] > [data-card]').evaluateAll(cards => cards.map(c => c.getAttribute('aria-label')))

async function setup(page: Page) {
	await signupFreshUser(page)
	const projectId = await createProject(page, 'Undoing')
	const key = await createApiKey(page)
	// With points, as a card without them asks for some where Start would be
	const create = async (title: string, state: string) =>
		Created.parse(await mcp(page, key, 'create_story', { projectId, title, state, points: 2 }))
	const update = (storyId: string, args: Record<string, unknown>) =>
		mcp(page, key, 'update_story', { projectId, storyId, ...args })
	return { projectId, create, update }
}

test.describe('Undo', () => {
	test('from the message after Accept, Reject and Close puts the story back in its place', async ({ page }) => {
		const { projectId, create } = await setup(page)
		for (const title of ['One', 'Two', 'Three']) await create(title, 'delivered')
		await openBoard(page, projectId)
		const before = await titles(page)

		await button(page, 'Two', 'Accept story').click()
		await message(page, 'Accepted TR-2').getByRole('button', { name: 'Undo' }).click()
		await expect(message(page, 'Undone: accepting TR-2')).toContainText('Two')
		await expect(button(page, 'Two', 'Accept story')).toBeVisible()
		await expect(card(page, 'Two')).toBeFocused()
		expect(await titles(page)).toEqual(before)

		await button(page, 'Two', 'Reject story').click()
		await page.getByLabel('Reason for rejecting').fill('Wrong total')
		await page.keyboard.press('Enter')
		await message(page, 'Rejected TR-2').getByRole('button', { name: 'Undo' }).click()
		await expect(button(page, 'Two', 'Accept story')).toBeVisible()
		expect(await titles(page)).toEqual(before)

		await card(page, 'Two').click()
		const closed = boardActionSaved(page, 'close')
		await card(page, 'Two').getByRole('button', { name: 'Close', exact: true }).click()
		await closed
		await expect(card(page, 'Two')).toHaveCount(0)
		await message(page, 'Closed TR-2').getByRole('button', { name: 'Undo' }).click()
		await expect(card(page, 'Two')).toBeVisible()
		expect(await titles(page)).toEqual(before)
	})

	test('with the keyboard goes back one change at a time, and never while typing', async ({ page }) => {
		const { projectId, create } = await setup(page)
		await create('One', 'unstarted')
		await create('Two', 'started')
		await openBoard(page, projectId)
		await button(page, 'One', 'Start story').click()
		await expect(button(page, 'One', 'Finish story')).toBeEnabled()
		await button(page, 'Two', 'Finish story').click()
		await expect(button(page, 'Two', 'Deliver story')).toBeEnabled()

		let undos = 0
		page.on('request', r => {
			if ((r.postData() ?? '').includes('moveId')) undos++
		})
		// Nothing typed: the browser's own undo would bring it back, and with it a search over the board
		const search = page.getByRole('textbox', { name: 'Search stories' })
		await search.focus()
		await page.keyboard.press(UNDO)
		await search.blur()
		await page.keyboard.press('?')
		const shortcuts = page.getByRole('dialog', { name: 'Keyboard shortcuts' })
		await expect(shortcuts).toContainText('Undo your last move or state change')
		await page.keyboard.press(UNDO)
		await page.keyboard.press('Escape')
		await expect(shortcuts).toBeHidden()
		await expect(button(page, 'Two', 'Deliver story')).toBeVisible()

		await page.keyboard.press(UNDO)
		await page.keyboard.press(UNDO)
		await expect(button(page, 'Two', 'Finish story')).toBeVisible()
		await expect(button(page, 'One', 'Start story')).toBeVisible()
		expect(undos).toBe(2)
	})

	test('leaves someone who went on typing where they are, and offers to show the story', async ({ page }) => {
		const { projectId, create } = await setup(page)
		await create('One', 'delivered')
		await create('Two', 'unstarted')
		await openBoard(page, projectId, '?story=2')
		const title = card(page, 'Two').getByLabel('Story title')
		await expect(title).toBeVisible()
		await button(page, 'One', 'Accept story').click()
		const undo = message(page, 'Accepted TR-1').getByRole('button', { name: 'Undo' })
		await expect(undo).toBeVisible()
		await expect(card(page, 'One')).toHaveCount(0)

		let release = () => {}
		const held = new Promise<void>(resolve => (release = resolve))
		await page.route('**/*', async route => {
			if (isBoardLoad(route.request())) await held
			await route.fallback().catch(() => {})
		})
		await undo.click()
		await title.focus()
		await page.keyboard.type(' ha')
		release()
		await expect(message(page, 'Undone: accepting TR-1').getByRole('button', { name: 'View' })).toBeVisible()
		await expect(title).toBeFocused()
		await page.keyboard.type('lf')
		await expect(title).toHaveValue(/ half/)
		await expect(page.getByRole('dialog')).toHaveCount(0)
	})

	test("the message goes when its board is left, so it can't act on another one", async ({ page }) => {
		const { projectId, create } = await setup(page)
		await create('One', 'delivered')
		await openBoard(page, projectId)
		await button(page, 'One', 'Accept story').click()
		await expect(message(page, 'Accepted TR-1')).toBeVisible()
		await page.locator('a[href="/tracker?list"]:visible').first().click()
		await expect(page).toHaveURL(/\/tracker\?list$/)
		await expect(message(page, 'Accepted TR-1')).toHaveCount(0)
	})

	test('shows the card again, from the other tab of a phone and out of a folded iteration', async ({ page }) => {
		const { projectId, create } = await setup(page)
		await create('Planned', 'unstarted')
		await create('Parked', 'unscheduled')
		await page.setViewportSize({ width: 375, height: 812 })
		await openBoard(page, projectId)
		// Last, as the closed menu has buttons of the same names
		const tab = (name: RegExp) => page.locator('button').filter({ hasText: name }).last()
		await tab(/^Icebox/).click()
		await button(page, 'Parked', 'To backlog').click()
		await tab(/^Current \/ Backlog/).click()
		await expect(button(page, 'Parked', 'Start story')).toBeEnabled()
		await page.keyboard.press(UNDO)
		await expect(message(page, 'Undone: moving TR-2 to the backlog')).toContainText('Parked')
		await expect(button(page, 'Parked', 'To backlog')).toBeInViewport()

		await tab(/^Current \/ Backlog/).click()
		await button(page, 'Planned', 'Start story').click()
		await expect(button(page, 'Planned', 'Finish story')).toBeEnabled()
		await tab(/ - Current/).click()
		await expect(card(page, 'Planned')).toHaveCount(0)
		await page.keyboard.press(UNDO)
		await expect(button(page, 'Planned', 'Start story')).toBeInViewport()
	})

	test('from a view without the story offers to open it', async ({ page }) => {
		const { projectId, create } = await setup(page)
		await create('One', 'delivered')
		await openBoard(page, projectId)
		await button(page, 'One', 'Accept story').click()
		await expect(message(page, 'Accepted TR-1')).toBeVisible()
		await page.locator('button:visible').filter({ hasText: /^Done/ }).click()
		await expect(card(page, 'One')).toBeVisible()
		await page.keyboard.press(UNDO)
		await message(page, 'Undone: accepting TR-1').getByRole('button', { name: 'View' }).click()
		await expect(button(page, 'One', 'Accept story')).toBeVisible()
	})

	test('the message waits while it has the focus, and the next one still leaves by itself', async ({ page }) => {
		const { projectId, create } = await setup(page)
		await create('One', 'delivered')
		await create('Two', 'unstarted')
		await openBoard(page, projectId)
		await button(page, 'One', 'Accept story').click()
		const accepted = message(page, 'Accepted TR-1')
		await expect(accepted.locator('kbd')).toBeVisible()
		// Cmd+Z would now undo the start
		await button(page, 'Two', 'Start story').click()
		await expect(accepted.locator('kbd')).toHaveCount(0)

		await page.keyboard.press('F8')
		await page.keyboard.press('Tab')
		await page.keyboard.press('Tab')
		await expect(accepted.getByRole('button', { name: 'Undo' })).toBeFocused()
		await page.waitForTimeout(10_500)
		await page.keyboard.press('Enter')
		await expect(message(page, 'Undone: accepting TR-1')).toBeVisible()
		await expect(card(page, 'One')).toBeFocused()
		await expect(message(page, 'Undone')).toHaveCount(0, { timeout: 8000 })
	})

	test('pressed while the accept is still being saved undoes that accept, not the change before it', async ({ page }) => {
		const { projectId, create } = await setup(page)
		await create('One', 'started')
		await create('Two', 'delivered')
		await openBoard(page, projectId)
		await button(page, 'One', 'Finish story').click()
		await expect(button(page, 'One', 'Deliver story')).toBeEnabled()

		let answer = () => {}
		const held = new Promise<void>(resolve => (answer = resolve))
		await page.route('**/*', async route => {
			if ((route.request().postData() ?? '').includes('accept')) await held
			await route.fallback()
		})
		await button(page, 'Two', 'Accept story').click()
		await page.keyboard.press(UNDO)
		answer()
		await expect(button(page, 'Two', 'Accept story')).toBeVisible()
		await expect(button(page, 'One', 'Deliver story')).toBeVisible()
	})

	test('never undoes an older change of another story when a quick second State pick hid the first', async ({ page }) => {
		const { projectId, create } = await setup(page)
		await create('One', 'started')
		await create('Two', 'unstarted')
		await openBoard(page, projectId)
		await button(page, 'One', 'Finish story').click()
		await expect(button(page, 'One', 'Deliver story')).toBeEnabled()

		// The first pick lands, but the second goes out before its answer is back, so the browser drops that answer
		let landed = () => {}
		const firstLanded = new Promise<void>(resolve => (landed = resolve))
		await page.route('**/*', async route => {
			const sent = new URLSearchParams(route.request().postData() ?? '').get('json') ?? ''
			if (!sent.includes('"state":"started"')) return route.fallback()
			await route.fetch()
			landed()
		})
		let undos = 0
		page.on('request', r => {
			if ((r.postData() ?? '').includes('moveId')) undos++
		})
		await card(page, 'Two').click()
		const pick = async (state: string) => {
			await card(page, 'Two').getByLabel('State', { exact: true }).click()
			await page.getByRole('option', { name: state }).click()
		}
		await pick('Started')
		await firstLanded
		const second = boardActionSaved(page, 'update', '"state":"finished"')
		await pick('Finished')
		await second
		await page.keyboard.press(UNDO)
		await expect(button(page, 'Two', 'Finish story')).toBeVisible()
		await page.keyboard.press(UNDO)
		await page.waitForTimeout(1000)
		expect(undos).toBe(1)
		await expect(button(page, 'One', 'Deliver story')).toBeVisible()
	})

	test('says so and changes nothing when an agent has changed the story since', async ({ page }) => {
		const { projectId, create, update } = await setup(page)
		const { id } = await create('One', 'started')
		await openBoard(page, projectId)
		await button(page, 'One', 'Finish story').click()
		await expect(button(page, 'One', 'Deliver story')).toBeEnabled()
		await update(id, { state: 'delivered' })
		await expect(button(page, 'One', 'Accept story')).toBeVisible()
		await page.keyboard.press(UNDO)
		await expect(message(page, 'This story has changed since, so nothing was undone.')).toBeVisible()
		await expect(button(page, 'One', 'Accept story')).toBeVisible()
	})
})
