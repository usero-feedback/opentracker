import { expect, test, type Page } from '@playwright/test'
import { z } from 'zod'
import { boardActionSaved, createApiKey, createProject, mcp, openBoard, signupFreshUser } from '../utils/fixtures'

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
		await expect(button(page, 'Two', 'Accept story')).toBeVisible()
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
		await expect(shortcuts).toContainText('Undo your last move or change of state')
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
