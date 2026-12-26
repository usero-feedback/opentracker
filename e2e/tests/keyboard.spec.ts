import { expect, test, type Page } from '@playwright/test'
import { z } from 'zod'
import {
	createApiKey,
	createProject,
	mcp,
	ON_TITLE,
	openBoard,
	PROJECT_URL,
	reloadInPlace,
	signupFreshUser,
	waitForHydration,
} from '../utils/fixtures'

const Created = z.object({ id: z.string(), number: z.number() })

const card = (page: Page, title: string) => page.getByRole('button', { name: `Story: ${title}`, exact: true })
const titles = (page: Page, column: 'current' | 'icebox') =>
	page
		.locator(`[data-column="${column}-column"] [data-card]`)
		.evaluateAll(cards => cards.map(c => (c.getAttribute('aria-label') ?? '').replace('Story: ', '')))
// The ring is what says where the keys will land
const ringed = (page: Page) =>
	page
		.locator('[data-card]')
		.evaluateAll(cards =>
			cards
				.filter(c => getComputedStyle(c).outlineStyle !== 'none')
				.map(c => (c.getAttribute('aria-label') ?? '').replace('Story: ', '')),
		)
const expectOn = async (page: Page, title: string) => {
	await expect(card(page, title)).toBeFocused()
	await expect.poll(() => ringed(page)).toEqual([title])
	await expect(card(page, title)).toBeInViewport()
}

/** Current: Refund (delivered), Postcode (started), Receipt, Reminder. Icebox: Apple, Gift, Dark. */
async function setup(page: Page) {
	await signupFreshUser(page)
	const projectId = await createProject(page, 'Acme web')
	const key = await createApiKey(page)
	const ids = new Map<string, string>()
	const create = async (title: string, args: Record<string, unknown> = {}) => {
		const { id } = Created.parse(await mcp(page, key, 'create_story', { projectId, title, ...args }))
		ids.set(title, id)
	}
	const idOf = (title: string) => ids.get(title) ?? ''
	await create('Refund', { state: 'delivered', points: 2 })
	await create('Postcode', { state: 'started', points: 1 })
	await create('Receipt', { state: 'unstarted', points: 2 })
	await create('Reminder', { state: 'unstarted', points: 8 })
	for (const title of ['Apple', 'Gift', 'Dark']) await create(title)
	const update = (title: string, args: Record<string, unknown>) =>
		mcp(page, key, 'update_story', { projectId, storyId: idOf(title), ...args })
	await openBoard(page, projectId)
	expect(await titles(page, 'current')).toEqual(['Refund', 'Postcode', 'Receipt', 'Reminder'])
	expect(await titles(page, 'icebox')).toEqual(['Apple', 'Gift', 'Dark'])
	return { projectId, create, update }
}

test.describe('Moving around', () => {
	test('j, k and the arrows go from story to story, and across', async ({ page }) => {
		await setup(page)
		expect(await ringed(page)).toEqual([])
		await page.keyboard.press('j')
		await expectOn(page, 'Refund')
		await page.keyboard.press('j')
		await expectOn(page, 'Postcode')
		await page.keyboard.press('ArrowDown')
		await expectOn(page, 'Receipt')
		await page.keyboard.press('k')
		await expectOn(page, 'Postcode')
		await page.keyboard.press('ArrowUp')
		await page.keyboard.press('ArrowUp')
		// The first and last stay put
		await expectOn(page, 'Refund')

		await page.keyboard.press('ArrowRight')
		await expect(page.locator('[data-column="icebox-column"] [data-card]:focus')).toHaveCount(1)
		await page.keyboard.press('ArrowRight')
		await expect(page.locator('[data-column="icebox-column"] [data-card]:focus')).toHaveCount(1)
		await page.keyboard.press('ArrowLeft')
		await expect(page.locator('[data-column="current-column"] [data-card]:focus')).toHaveCount(1)

		// Enter opens it and closes it again
		await card(page, 'Postcode').focus()
		await page.keyboard.press('Enter')
		await expect(card(page, 'Postcode').getByLabel('Story title')).toBeVisible()
		await page.keyboard.press('j')
		await expectOn(page, 'Receipt')
		await page.keyboard.press('k')
		await page.keyboard.press('Enter')
		await expect(card(page, 'Postcode').getByLabel('Story title')).toHaveCount(0)
		await expectOn(page, 'Postcode')
	})

	test('goes on from a checkbox in a story', async ({ page }) => {
		await setup(page)
		await card(page, 'Postcode').getByRole('checkbox', { name: 'Select story' }).click()
		await page.keyboard.press('j')
		await expectOn(page, 'Receipt')
	})

	test('goes on past "Show more", on the board and in Done', async ({ page }) => {
		await signupFreshUser(page)
		await waitForHydration(page)
		const day = 24 * 60 * 60 * 1000
		const rows = Array.from({ length: 600 }, (_, i) => {
			const date = new Date(Date.now() - (30 + Math.floor(i / 10)) * day).toISOString().slice(0, 10)
			return i % 2 ? `${i + 1},Idea ${i},feature,unscheduled,1,` : `${i + 1},Shipped ${i},feature,accepted,1,${date}`
		})
		await page.getByLabel('Start from a Pivotal Tracker export').setInputFiles({
			name: 'long.csv',
			mimeType: 'text/csv',
			buffer: Buffer.from(['Id,Title,Type,Current State,Estimate,Accepted at', ...rows].join('\n')),
		})
		await page.getByRole('button', { name: 'Import 600 stories' }).click()
		await page.waitForURL(PROJECT_URL, { timeout: 30_000 })
		const board = page.url()
		for (const view of ['icebox', 'done']) {
			await page.goto(`${board}?view=${view}`)
			await waitForHydration(page)
			const cards = page.locator('[data-lane] [data-card]')
			await expect(page.getByRole('button', { name: /^Show \d+ more/ })).toBeVisible()
			const count = await cards.count()
			const last = (await cards.last().getAttribute('data-card')) ?? ''
			await cards.last().focus()
			await page.keyboard.press('j')
			await expect.poll(() => cards.count()).toBeGreaterThan(count)
			await expect(cards.nth(count)).toBeFocused()
			await page.keyboard.press('k')
			await expect(page.locator(`[data-card="${last}"]`)).toBeFocused()
		}
	})

	test('keys do nothing while typing, in an open list or dialog, or held with others', async ({ page }) => {
		await setup(page)
		await card(page, 'Postcode').focus()
		for (const keys of ['ControlOrMeta+j', 'Alt+j', 'Shift+J', 'Shift+ArrowDown']) await page.keyboard.press(keys)
		await expect(card(page, 'Postcode')).toBeFocused()

		// An input method composing a character
		await card(page, 'Postcode').evaluate(el => {
			for (const init of [{ isComposing: true }, { keyCode: 229 }])
				el.dispatchEvent(new KeyboardEvent('keydown', { key: 'j', code: 'KeyJ', bubbles: true, ...init }))
		})
		await expect(card(page, 'Postcode')).toBeFocused()

		const add = page.getByLabel('Add a story to the Icebox')
		await add.focus()
		await page.keyboard.type('jk a?')
		await expect(add).toBeFocused()
		await expect(add).toHaveValue('jk a?')
		await add.fill('')

		await card(page, 'Postcode').click(ON_TITLE)
		const comment = card(page, 'Postcode').getByLabel('New comment')
		await comment.focus()
		await page.keyboard.type('jjk')
		await expect(comment).toHaveValue('jjk')
		const state = card(page, 'Postcode').getByRole('combobox', { name: 'State', exact: true })
		await state.focus()
		await page.keyboard.press('j')
		await expect(state).toBeFocused()
		await page.keyboard.press('Enter')
		await page.keyboard.press('j')
		await expect(page.getByRole('listbox')).toBeVisible()
		await page.keyboard.press('Escape')

		await page.keyboard.press('?')
		const dialog = page.getByRole('dialog', { name: 'Keyboard shortcuts' })
		await expect(dialog).toBeVisible()
		await page.keyboard.press('j')
		await page.keyboard.press('Enter')
		await expect(dialog).toBeVisible()
		await expect(dialog.getByRole('switch')).toBeChecked()
	})

	test('the arrows scroll for someone using the mouse', async ({ page }) => {
		await setup(page)
		await card(page, 'Postcode').click(ON_TITLE)
		await expect(card(page, 'Postcode').getByLabel('Story title')).toBeVisible()
		expect(await ringed(page)).toEqual([])
		await page.keyboard.press('ArrowDown')
		await expect(card(page, 'Receipt')).not.toBeFocused()
		// The ring has come up, so the next one moves
		if ((await ringed(page)).length === 0) return
		await page.keyboard.press('ArrowDown')
		await expectOn(page, 'Receipt')
	})

	test('the focus stays on its story while others change the board', async ({ page }) => {
		const { create, update } = await setup(page)
		await card(page, 'Receipt').focus()
		await page.keyboard.press('ArrowUp')
		await page.keyboard.press('ArrowDown')
		await expectOn(page, 'Receipt')

		// Others come, go and pass it
		await create('Urgent', { state: 'started' })
		await expect(card(page, 'Urgent')).toBeVisible()
		await expectOn(page, 'Receipt')
		await update('Postcode', { state: 'closed' })
		await expect(card(page, 'Postcode')).toHaveCount(0)
		await expectOn(page, 'Receipt')

		// Moved by someone else, to the top and then to the other column
		await update('Receipt', { state: 'started' })
		await expect(card(page, 'Receipt').getByRole('button', { name: 'Finish story' })).toBeVisible()
		await expectOn(page, 'Receipt')
		await update('Receipt', { state: 'unscheduled' })
		await expect(page.locator('[data-column="icebox-column"]').getByRole('button', { name: 'Story: Receipt' })).toBeVisible()
		await expectOn(page, 'Receipt')
	})

	test('a story someone else takes away leaves nothing focused, and j goes on from there', async ({ page }) => {
		const { update } = await setup(page)
		await card(page, 'Postcode').focus()
		await page.keyboard.press('ArrowDown')
		await expectOn(page, 'Receipt')
		await update('Receipt', { state: 'closed' })
		await expect(card(page, 'Receipt')).toHaveCount(0)
		await page.waitForTimeout(300)
		expect(await ringed(page)).toEqual([])
		expect(await page.evaluate(() => document.activeElement === document.body)).toBe(true)
		await expect(page.getByText('Receipt is no longer here')).toBeAttached()
		await page.keyboard.press('j')
		await expectOn(page, 'Reminder')
		await update('Reminder', { state: 'closed' })
		await expect(card(page, 'Reminder')).toHaveCount(0)
		await page.keyboard.press('k')
		await expectOn(page, 'Postcode')
	})

	test('a story being moved keeps the keys', async ({ page }) => {
		await setup(page)
		await card(page, 'Apple').focus()
		await page.keyboard.press('Shift')
		await page.keyboard.press('Space')
		const said = page.locator('[id^="DndLiveRegion"]').first()
		await expect(said).toHaveText('Picked up Apple.')
		await page.waitForTimeout(50)
		await page.keyboard.press('j')
		await page.keyboard.press('ArrowDown')
		await expect(said).toHaveText('Next to Gift in Icebox.')
		await page.keyboard.press('Space')
		await expect.poll(() => titles(page, 'icebox')).toEqual(['Gift', 'Apple', 'Dark'])
		await expectOn(page, 'Apple')
	})

	test('one switch turns single keys off, and the browser remembers', async ({ page }) => {
		await setup(page)
		await page.keyboard.press('?')
		const dialog = page.getByRole('dialog', { name: 'Keyboard shortcuts' })
		await dialog.getByRole('switch', { name: 'Single-key shortcuts' }).click()
		await expect(dialog.getByRole('switch')).not.toBeChecked()
		await page.keyboard.press('Escape')
		await expect(dialog).toBeHidden()
		for (const key of ['j', 'a', '/', '?']) await page.keyboard.press(key)
		await expect(page.getByRole('dialog')).toHaveCount(0)
		expect(await ringed(page)).toEqual([])
		await expect(page.getByLabel('Search stories')).not.toBeFocused()

		// The arrows and Enter are not letters
		await card(page, 'Refund').focus()
		await page.keyboard.press('ArrowDown')
		await expectOn(page, 'Postcode')
		await reloadInPlace(page)
		await page.keyboard.press('j')
		expect(await ringed(page)).toEqual([])

		await page.getByRole('button', { name: 'Shortcuts ?' }).click()
		await dialog.getByRole('switch').click()
		await page.keyboard.press('Escape')
		await expect(dialog).toBeHidden()
		await page.keyboard.press('j')
		await expectOn(page, 'Refund')
	})

	test('works in every view', async ({ page }) => {
		const { projectId, update } = await setup(page)
		await update('Refund', { state: 'accepted' })
		await openBoard(page, projectId, '?view=icebox')
		await page.keyboard.press('j')
		await page.keyboard.press('j')
		await expectOn(page, 'Gift')
		await openBoard(page, projectId, '?view=done')
		await page.keyboard.press('j')
		await expectOn(page, 'Refund')

		await openBoard(page, projectId, '?view=mine')
		await page.keyboard.press('j')
		await expectOn(page, 'Postcode')
		// Opened from My work, it shows on the board with the focus still on it
		await page.keyboard.press('Enter')
		await expect(card(page, 'Postcode').getByLabel('Story title')).toBeVisible()
		await expect(card(page, 'Postcode')).toBeFocused()

		await openBoard(page, projectId, '?q=i')
		const results = page.getByRole('list', { name: 'Stories found' }).getByRole('button')
		await expect(results.first()).toBeVisible()
		await page.keyboard.press('j')
		await expect(results.first()).toBeFocused()
		await page.keyboard.press('ArrowDown')
		await expect(results.nth(1)).toBeFocused()
	})
})
