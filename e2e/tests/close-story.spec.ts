import { expect, test, type Page } from '@playwright/test'
import { z } from 'zod'
import {
	boardActionSaved,
	createApiKey,
	createProject,
	errorToast,
	isBoardLoad,
	mcp,
	openBoard,
	signupFreshUser,
	waitForHydration,
} from '../utils/fixtures'

const Created = z.object({ id: z.string(), number: z.number() })

const card = (page: Page, title: string) => page.getByRole('button', { name: `Story: ${title}` })
const boxIn = (page: Page, title: string) => card(page, title).getByLabel('New comment')
const button = (page: Page, title: string, name: string) => card(page, title).getByRole('button', { name, exact: true })
const closedToast = (page: Page, number: number) =>
	page.locator('li[data-state="open"]').filter({ hasText: `Closed TR-${number}` })

/** Holds every reload of the board until let go. */
async function holdReload(page: Page) {
	let release = () => {}
	const released = new Promise<void>(resolve => (release = resolve))
	let asked = () => {}
	const waiting = new Promise<void>(resolve => (asked = resolve))
	let isHeld = true
	await page.route('**/*', async route => {
		if (isHeld && isBoardLoad(route.request())) {
			asked()
			await released
		}
		// Dropped by the page meanwhile, there is nothing to continue
		await route.fallback().catch(() => {})
	})
	return {
		waiting,
		release: () => {
			isHeld = false
			release()
		},
	}
}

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

		// Gone, with the focus on the next card and a way to look at it
		await expect(card(page, 'Dark mode')).toHaveCount(0)
		await expect(card(page, 'Light mode')).toBeFocused()
		await expect(page).not.toHaveURL(/story=/)
		await closedToast(page, 1).getByRole('button', { name: 'View' }).click()
		await expect(button(page, 'Dark mode', 'Reopen')).toBeVisible()
		await expect(button(page, 'Dark mode', 'Close')).toHaveCount(0)
		await expect(card(page, 'Dark mode').getByLabel('Comments')).toContainText('Nobody asked for it')
		await expect(boxIn(page, 'Dark mode')).toHaveValue('')
		await page.keyboard.press('Escape')
		await expect(card(page, 'Dark mode')).toHaveCount(0)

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
		await expect(card(page, 'Dark mode')).toBeFocused()
	})

	test('from the icebox stays there, by keyboard, and Cmd+Enter only comments', async ({ page }) => {
		const { projectId, create } = await setup(page)
		for (const title of ['One', 'Two', 'Three']) await create(title)
		await openBoard(page, projectId, '?view=icebox')
		await card(page, 'Two').click()
		await boxIn(page, 'Two').fill('A thought')
		const posted = boardActionSaved(page, 'addComment', 'A thought')
		await boxIn(page, 'Two').press('ControlOrMeta+Enter')
		await posted
		await expect(boxIn(page, 'Two')).toHaveValue('')

		// Waits for the server, and a second press does nothing
		let sent = 0
		let answer = () => {}
		const held = new Promise<void>(resolve => (answer = resolve))
		await page.route('**/*', async route => {
			if (route.request().method() === 'POST' && (route.request().postData() ?? '').includes('close')) {
				sent++
				await held
			}
			await route.fallback()
		})
		await button(page, 'Two', 'Close').focus()
		await page.keyboard.press('Enter')
		await expect(button(page, 'Two', 'Closing...')).toBeFocused()
		await page.keyboard.press('Enter')
		answer()
		await expect(closedToast(page, 2)).toContainText('Two')
		await expect(card(page, 'Two')).toHaveCount(0)
		await expect(card(page, 'Three')).toBeFocused()
		await expect(page).toHaveURL(/view=icebox$/)
		expect(sent).toBe(1)
	})

	test('from the State picker is the same, and leaves a typed comment as the draft it was', async ({ page }) => {
		const { projectId, create } = await setup(page)
		await create('Dark mode', { state: 'unstarted' })
		await create('Light mode', { state: 'unstarted' })
		await openBoard(page, projectId, '?story=1')
		await boxIn(page, 'Dark mode').fill('Half a thought')

		await card(page, 'Dark mode').getByLabel('State', { exact: true }).focus()
		await page.keyboard.press('Enter')
		await expect(page.getByRole('option').last()).toHaveText('Closed')
		await page.keyboard.press('End')
		await expect(page.getByRole('option', { name: 'Closed' })).toBeFocused()
		const closed = boardActionSaved(page, 'close', '"content":""')
		await page.keyboard.press('Enter')
		await closed

		await expect(card(page, 'Dark mode')).toHaveCount(0)
		await expect(card(page, 'Light mode')).toBeFocused()
		await closedToast(page, 1).getByRole('button', { name: 'View' }).click()
		await expect(card(page, 'Dark mode').getByText('No comments yet')).toBeVisible()
		await expect(boxIn(page, 'Dark mode')).toHaveValue('Half a thought')
		// Nothing to pick on a closed story: Reopen is beside it
		await expect(card(page, 'Dark mode').getByLabel('State', { exact: true })).toHaveCount(0)
		await expect(button(page, 'Dark mode', 'Reopen')).toBeVisible()
	})

	test('from the State picker is refused like the button, and an accepted story does not offer it', async ({ page }) => {
		const { projectId, create, update } = await setup(page)
		const story = await create('Dark mode', { state: 'delivered' })
		await page.routeWebSocket(/\/live$/, () => {})
		await page.goto(`/tracker/${projectId}?story=1`)
		await waitForHydration(page)
		await boxIn(page, 'Dark mode').fill('Too late')
		await update(story.id, { state: 'accepted' })
		const state = card(page, 'Dark mode').getByLabel('State', { exact: true })
		await state.click()
		await page.getByRole('option', { name: 'Closed' }).click()
		await expect(errorToast(page, "This story is accepted, so it can't be closed.")).toBeVisible()
		await expect(card(page, 'Dark mode').getByRole('alert')).toHaveText("This story is accepted, so it can't be closed.")
		await expect(boxIn(page, 'Dark mode')).toHaveValue('Too late')

		await expect(state).toHaveText('Accepted')
		await state.click()
		await expect(page.getByRole('option', { name: 'Rejected' })).toBeVisible()
		await expect(page.getByRole('option', { name: 'Closed' })).toHaveCount(0)
	})

	for (const [from, state] of [
		['current', 'unstarted'],
		['icebox', 'unscheduled'],
	] as const) {
		test(`from ${from}, stays gone when opening the next card drops the reload, and View shows it closed`, async ({ page }) => {
			const { projectId, create } = await setup(page)
			await create('Dark mode', { state })
			await create('Light mode', { state })
			await openBoard(page, projectId, `?view=${from}&story=1`)
			const reload = await holdReload(page)
			await button(page, 'Dark mode', 'Close').click()
			await reload.waiting
			await card(page, 'Light mode').click()
			await expect(page).toHaveURL(/story=2/)
			await expect(button(page, 'Light mode', 'Close')).toBeVisible()
			// Long enough for the board to have drawn it again
			await page.waitForTimeout(300)
			await expect(card(page, 'Dark mode')).toHaveCount(0, { timeout: 1 })

			await closedToast(page, 1).getByRole('button', { name: 'View' }).click()
			await expect(button(page, 'Dark mode', 'Reopen')).toBeVisible()
			reload.release()
			await expect(card(page, 'Light mode')).toHaveCount(1)
			await expect(card(page, 'Dark mode')).toHaveCount(1)
			await button(page, 'Dark mode', 'Reopen').click()
			await expect(card(page, 'Dark mode').getByLabel('State', { exact: true })).toHaveText('Icebox')
		})
	}

	test('on a slow computer the card still goes at once, with its message', async ({ page, browserName }) => {
		test.skip(browserName !== 'chromium', 'only Chromium can slow the processor down')
		test.setTimeout(90_000)
		const { projectId, create } = await setup(page)
		for (const title of ['One', 'Two', 'Three']) await create(title, { state: 'unstarted' })
		await openBoard(page, projectId)
		const cdp = await page.context().newCDPSession(page)
		await cdp.send('Emulation.setCPUThrottlingRate', { rate: 6 })
		for (const [i, title] of ['One', 'Two', 'Three'].entries()) {
			await card(page, title).getByText(title, { exact: true }).click()
			await boxIn(page, title).fill('Not doing this')
			await button(page, title, 'Close with comment').click()
			await expect(closedToast(page, i + 1)).toBeVisible()
			await expect(card(page, title)).toHaveCount(0)
		}
	})

	test('a deleted story stays gone too when opening the next card drops the reload', async ({ page }) => {
		const { projectId, create } = await setup(page)
		await create('Dark mode', { state: 'unstarted' })
		await create('Light mode', { state: 'unstarted' })
		await openBoard(page, projectId, '?story=1')
		const reload = await holdReload(page)
		page.once('dialog', dialog => dialog.accept())
		await button(page, 'Dark mode', 'Delete story').click()
		await reload.waiting
		await card(page, 'Light mode').click()
		await expect(button(page, 'Light mode', 'Close')).toBeVisible()
		// Long enough for the board to have drawn it again
		await page.waitForTimeout(300)
		await expect(card(page, 'Dark mode')).toHaveCount(0, { timeout: 1 })
		reload.release()
	})

	test('comes back when someone reopens it before the board has reloaded', async ({ page }) => {
		const { projectId, create, update } = await setup(page)
		const story = await create('Dark mode', { state: 'unstarted' })
		await openBoard(page, projectId, '?story=1')
		const reload = await holdReload(page)
		await button(page, 'Dark mode', 'Close').click()
		await reload.waiting
		await update(story.id, { state: 'unscheduled' })
		reload.release()
		await expect(card(page, 'Dark mode')).toHaveCount(1)
	})

	test('planned by someone before the board has reloaded, says nothing of a reopening later', async ({ page }) => {
		const { projectId, create, update } = await setup(page)
		const story = await create('Dark mode', { state: 'unstarted' })
		await update(story.id, { state: 'closed' })
		await openBoard(page, projectId, '?story=1')
		const reload = await holdReload(page)
		await button(page, 'Dark mode', 'Reopen').click()
		await reload.waiting
		await update(story.id, { state: 'unstarted' })
		reload.release()
		const state = card(page, 'Dark mode').getByLabel('State', { exact: true })
		await expect(state).toHaveText('Planned')
		await update(story.id, { state: 'unscheduled' })
		await expect(state).toHaveText('Icebox')
		await page.waitForTimeout(300)
		await expect(page.getByText('Reopened Dark mode in the icebox')).toHaveCount(0)
	})

	test('opened from a search, goes back to it', async ({ page }) => {
		const { projectId, create } = await setup(page)
		await create('Dark mode')
		await create('Dark icons')
		await openBoard(page, projectId, '?q=dark')
		const results = page.getByRole('region', { name: 'Search results' })
		await results.getByRole('button', { name: /Dark mode/ }).click()
		await button(page, 'Dark mode', 'Close').click()
		await expect(closedToast(page, 1)).toBeVisible()
		await expect(results).toBeFocused()
		await expect(results.getByRole('listitem')).toHaveText([/Dark icons/])
		await expect(results.getByRole('button', { name: 'Show 1 closed story' })).toBeVisible()
	})

	test('while someone has it open in the icebox, stays open for them', async ({ page }) => {
		const { projectId, create, update } = await setup(page)
		const story = await create('Dark mode')
		await openBoard(page, projectId, '?view=icebox&story=1')
		await boxIn(page, 'Dark mode').fill('Half a thought')
		await update(story.id, { state: 'closed' })
		await expect(button(page, 'Dark mode', 'Reopen')).toBeVisible()
		await expect(boxIn(page, 'Dark mode')).toHaveValue('Half a thought')
		await page.setViewportSize({ width: 375, height: 812 })
		await page.goto(`/tracker/${projectId}?story=1`)
		await waitForHydration(page)
		await button(page, 'Dark mode', 'Reopen').click()
		// The phone goes to the icebox tab with it, title and all
		await expect(button(page, 'Dark mode', 'To backlog')).toBeVisible()
		const title = await card(page, 'Dark mode').getByLabel('Story title').boundingBox()
		expect(title?.height).toBeGreaterThan(10)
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
		await expect(boxIn(page, 'Dark mode')).toBeFocused()
		await expect(card(page, 'Dark mode').getByRole('alert')).toHaveText("This story is accepted, so it can't be closed.")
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
