import { expect, test, type Page } from '@playwright/test'
import { z } from 'zod'
import {
	boardActionSaved,
	createApiKey,
	createProject,
	errorToast,
	mcp,
	openBoard,
	signupFreshUser,
	waitForHydration,
} from '../utils/fixtures'

const Created = z.object({ id: z.string(), number: z.number() })

const card = (page: Page, title: string) => page.getByRole('button', { name: `Story: ${title}` })
const boxIn = (page: Page, title: string) => card(page, title).getByLabel('New comment')
const button = (page: Page, title: string, name: string) => card(page, title).getByRole('button', { name, exact: true })

async function setup(page: Page) {
	await signupFreshUser(page)
	const projectId = await createProject(page, 'Closing')
	const key = await createApiKey(page)
	const create = async (title: string, args: Record<string, unknown> = {}) =>
		Created.parse(await mcp(page, key, 'create_story', { projectId, title, ...args }))
	const update = (storyId: string, args: Record<string, unknown>) =>
		mcp(page, key, 'update_story', { projectId, storyId, ...args })
	return { projectId, create, update }
}

test.describe('Closing a story', () => {
	test('with a comment takes it off the board, search finds it, and reopening puts it in the icebox', async ({ page }) => {
		const { projectId, create } = await setup(page)
		await create('Dark mode', { state: 'unstarted' })
		await create('Light mode', { state: 'unstarted' })
		await openBoard(page, projectId, '?story=1')

		await expect(button(page, 'Dark mode', 'Close')).toBeVisible()
		await boxIn(page, 'Dark mode').fill('Nobody asked for it')
		await expect(button(page, 'Dark mode', 'Close')).toHaveCount(0)
		const closed = boardActionSaved(page, 'close', 'Nobody asked for it')
		await button(page, 'Dark mode', 'Close with comment').click()
		await closed

		// Still open to look at, with the comment saved and the box empty
		await expect(button(page, 'Dark mode', 'Reopen')).toBeVisible()
		await expect(card(page, 'Dark mode').getByLabel('Comments')).toContainText('Nobody asked for it')
		await expect(boxIn(page, 'Dark mode')).toHaveValue('')
		await page.keyboard.press('Escape')
		await expect(card(page, 'Dark mode')).toHaveCount(0)
		await expect(card(page, 'Light mode')).toBeVisible()

		await page.goto(`/tracker/${projectId}?q=dark`)
		await waitForHydration(page)
		const results = page.getByRole('region', { name: 'Search results' })
		await expect(results).toContainText('Only closed stories match')
		await results.getByRole('button', { name: 'Show 1 closed story' }).click()
		await results.getByRole('listitem').getByRole('button').click()
		await expect(button(page, 'Dark mode', 'Reopen')).toBeVisible()
		await expect(page).toHaveURL(/story=1/)

		const reopened = boardActionSaved(page, 'reopen')
		await button(page, 'Dark mode', 'Reopen').click()
		await reopened
		await expect(button(page, 'Dark mode', 'Close')).toBeVisible()
		await expect(page.locator('[data-story-number="1"]')).toHaveCount(1)
		await expect(card(page, 'Dark mode').getByLabel('State', { exact: true })).toHaveText('Icebox')
	})

	test('refused because someone accepted it, keeps the words', async ({ page }) => {
		const { projectId, create, update } = await setup(page)
		const story = await create('Dark mode', { state: 'delivered' })
		// No live updates, so this tab doesn't hear about the accept
		await page.routeWebSocket(/\/live$/, () => {})
		await page.goto(`/tracker/${projectId}?story=1`)
		await waitForHydration(page)
		await boxIn(page, 'Dark mode').fill('Too late')
		await update(story.id, { state: 'accepted' })
		await button(page, 'Dark mode', 'Close with comment').click()
		await expect(errorToast(page, "This story is accepted, so it can't be closed.")).toBeVisible()
		await expect(boxIn(page, 'Dark mode')).toHaveValue('Too late')
	})

	test('leaves an open board standing: the card goes, and what waited for it is free', async ({ page }) => {
		const errors: string[] = []
		page.on('pageerror', error => errors.push(error.message))
		const { projectId, create, update } = await setup(page)
		const gate = await create('Gate', { state: 'unstarted' })
		const waits = await create('Waits', { state: 'unstarted' })
		await update(waits.id, { blockedBy: [gate.id] })
		await openBoard(page, projectId, '?story=2')
		const group = card(page, 'Waits').getByRole('group', { name: 'Blocked by' })
		await expect(group.getByRole('status')).toHaveText('Blocked by')

		await update(gate.id, { state: 'closed' })
		await expect(card(page, 'Gate')).toHaveCount(0)
		await expect(group.getByRole('status')).toHaveText('Unblocked')
		await expect(group.getByRole('listitem')).toContainText('Closed')
		expect(errors).toEqual([])
	})
})
