import { readFile } from 'node:fs/promises'
import { test, expect, type Locator, type Page } from '@playwright/test'
import { createProject, signupFreshUser, waitForHydration } from '../utils/fixtures'

const story = (page: Page, title: string): Locator => page.getByRole('button', { name: `Story: ${title}` })

// Board actions post one urlencoded json field
const posted = (page: Page, intent: string) =>
	page.waitForResponse(
		r => r.request().method() === 'POST' && decodeURIComponent(r.request().postData() ?? '').includes(`"type":"${intent}"`),
	)

async function addStory(page: Page, title: string, description: string) {
	await page.locator('[aria-label="Add story to Icebox"]:visible').first().click()
	const dialog = page.getByRole('dialog', { name: 'Add Story' })
	await dialog.locator('#title').fill(title)
	await dialog.locator('#description').fill(description)
	const created = posted(page, 'create')
	await dialog.getByRole('button', { name: 'Add to Icebox' }).click()
	await expect(dialog).toBeHidden()
	await created
	// A story opens once the server has given it a number
	await expect(page.locator('[data-story-number]').filter({ has: story(page, title) })).not.toHaveAttribute(
		'data-story-number',
		'0',
	)
}

async function open(page: Page, title: string): Promise<Locator> {
	const card = story(page, title)
	await card.getByText(title, { exact: true }).click()
	return card
}

test.describe('Tasks, blockers, CSV export and shortcuts', () => {
	test('tick a task, block and unblock, export the CSV, and use the shortcuts', async ({ page }) => {
		await signupFreshUser(page)
		const projectId = await createProject(page, `Parity ${Date.now()}`)
		await waitForHydration(page)
		const title = 'Daily payouts'
		await addStory(page, title, 'Pay sellers daily.\n\n- [ ] Payout job\n- [ ] Email the seller')
		await expect(story(page, title).getByLabel('0 of 2 tasks done')).toBeVisible()

		// Ticking a task saves it straight away
		let card = await open(page, title)
		const saved = posted(page, 'toggleTask')
		await card.locator('.task-list-item input[type="checkbox"]').first().check()
		await saved
		await page.keyboard.press('Escape')
		await expect(story(page, title).getByLabel('1 of 2 tasks done')).toBeVisible()
		await page.reload()
		await waitForHydration(page)
		await expect(story(page, title).getByLabel('1 of 2 tasks done')).toBeVisible()

		// Block with a reason, then unblock
		card = await open(page, title)
		await card.getByRole('button', { name: 'Mark blocked' }).click()
		await card.getByRole('combobox', { name: 'Blocked by' }).fill('Waiting on bank keys')
		const blocked = posted(page, 'setBlocked')
		await card.getByRole('combobox', { name: 'Blocked by' }).press('Enter')
		await blocked
		await expect(card.getByRole('button', { name: 'Waiting on bank keys' })).toBeVisible()
		await page.keyboard.press('Escape')
		await page.reload()
		await waitForHydration(page)
		await expect(story(page, title).getByTitle('Waiting on bank keys')).toHaveText('Blocked')

		card = await open(page, title)
		const unblocked = posted(page, 'setBlocked')
		await card.getByRole('button', { name: 'Remove note' }).click()
		await unblocked
		await expect(card.getByRole('button', { name: 'Mark blocked' })).toBeVisible()
		await page.keyboard.press('Escape')
		await expect(story(page, title).getByText('Blocked', { exact: true })).toHaveCount(0)

		// Export downloads the board in Pivotal's columns
		const download = page.waitForEvent('download')
		await page.getByRole('link', { name: 'Export CSV' }).click()
		const file = await download
		expect(file.suggestedFilename()).toMatch(/^Parity_\d+_\d{8}_\d{4}\.csv$/)
		const csv = await readFile(await file.path(), 'utf8')
		expect(csv.split('\r\n')[0]).toContain('Id,Title,Labels,Iteration')
		expect(csv).toContain('- [x] Payout job')
		expect(csv).toContain(`/tracker/${projectId}?story=1`)

		// ? lists the shortcuts, Esc closes it, / focuses search, a opens Add Story
		await page.keyboard.press('?')
		const shortcuts = page.getByRole('dialog', { name: 'Keyboard shortcuts' })
		await expect(shortcuts.getByText('Add a story')).toBeVisible()
		await page.keyboard.press('Escape')
		await expect(shortcuts).toBeHidden()
		await page.keyboard.press('/')
		const search = page.getByRole('textbox', { name: 'Search stories' })
		await expect(search).toBeFocused()
		await page.keyboard.type('a')
		await expect(page.getByRole('dialog', { name: 'Add Story' })).toBeHidden()
		await search.blur()

		// Typing in an open select jumps to an option, it doesn't open Add Story
		card = await open(page, title)
		await card.getByRole('combobox').first().click()
		await expect(page.getByRole('listbox')).toBeVisible()
		await page.keyboard.press('a')
		await expect(page.getByRole('dialog', { name: 'Add Story' })).toBeHidden()
		await page.keyboard.press('Escape')
		await expect(page.getByRole('listbox')).toBeHidden()
		await page.keyboard.press('Escape')

		await page.keyboard.press('a')
		await expect(page.getByRole('dialog', { name: 'Add Story' })).toBeVisible()
	})
})
