import { test, expect, type Locator, type Page, type Request } from '@playwright/test'
import { z } from 'zod'
import {
	boardActionSaved,
	createApiKey,
	createProject,
	mcp,
	openBoard,
	signupFreshUser,
	waitForHydration,
} from '../utils/fixtures'

// Text being typed into a story is never lost (docs: round 3 audit, B1 and B2)

const story = (page: Page, title: string): Locator => page.getByRole('button', { name: `Story: ${title}`, exact: true })
const description = (page: Page): Locator => page.getByRole('textbox', { name: 'Description' })
const comment = (page: Page): Locator => page.getByRole('textbox', { name: 'New comment' })
const Id = z.object({ id: z.string() })
const Saved = z.object({
	title: z.string(),
	description: z.string(),
	points: z.number().nullable(),
	comments: z.array(z.object({ content: z.string() })),
})

async function setup(page: Page, fields: Record<string, unknown> = {}) {
	await signupFreshUser(page)
	const projectId = await createProject(page, `Drafts ${Date.now()}`)
	await waitForHydration(page)
	const key = await createApiKey(page)
	const { id } = Id.parse(await mcp(page, key, 'create_story', { projectId, title: 'Checkout', type: 'chore', ...fields }))
	return {
		projectId,
		saved: async () => Saved.parse(await mcp(page, key, 'get_story', { projectId, storyId: id })),
		change: (args: Record<string, unknown>) => mcp(page, key, 'update_story', { projectId, storyId: id, ...args }),
		agent: (tool: string, args: Record<string, unknown>) => mcp(page, key, tool, { projectId, ...args }),
		storyId: id,
	}
}

const storedDrafts = (page: Page): Promise<string[]> =>
	page.evaluate(() => Object.keys(localStorage).filter(key => key.startsWith('draft:')))

async function typeDescription(page: Page, text: string): Promise<void> {
	await page.getByRole('button', { name: 'Edit description' }).click()
	await description(page).click()
	await page.keyboard.press('ControlOrMeta+End')
	await page.keyboard.type(text)
}

// Keeps the save that sends this, or only its answer, from arriving until released, even if the page has given up on it
async function holdSave(page: Page, field: string, value: string, hold: 'save' | 'answer' = 'save') {
	const isIt = (r: Request) =>
		r.method() === 'POST' && (new URLSearchParams(r.postData() ?? '').get('json') ?? '').includes(`"${field}":"${value}"`)
	const gate = Promise.withResolvers<void>()
	const landed = Promise.withResolvers<void>()
	const sent = page.waitForRequest(isIt)
	await page.route(/\/tracker\/[^/]+\.data/, async route => {
		if (!isIt(route.request())) return route.fallback()
		if (hold === 'save') await gate.promise
		const response = await route.fetch()
		landed.resolve()
		await gate.promise
		await route.fulfill({ response }).catch(() => {})
	})
	return { sent, landed: landed.promise, release: gate.resolve }
}

test.describe('An edit undone while its save is on the way', () => {
	test('is saved undone once the field is left', async ({ page }) => {
		const { projectId, saved } = await setup(page)
		await openBoard(page, projectId)
		await story(page, 'Checkout').click()
		const title = page.getByLabel('Story title')
		const save = await holdSave(page, 'title', 'Checkout flow')
		await title.fill('Checkout flow')
		await title.blur()
		await save.sent
		await title.fill('Checkout')
		await title.blur()
		const undone = boardActionSaved(page, 'update', '"title":"Checkout"')
		save.release()
		await undone
		await save.landed
		expect((await saved()).title).toBe('Checkout')
		await expect(title).toHaveValue('Checkout')
		await expect.poll(() => storedDrafts(page)).toEqual([])
	})

	test('is saved undone when the card is closed straight away', async ({ page }) => {
		const { projectId, saved } = await setup(page, { description: 'Agreed text' })
		await openBoard(page, projectId)
		await story(page, 'Checkout').click()
		const save = await holdSave(page, 'description', 'Agreed text, and more')
		await typeDescription(page, ', and more')
		await description(page).blur()
		await save.sent
		await description(page).fill('Agreed text')
		await page.getByRole('button', { name: 'Collapse story' }).click()
		await expect(description(page)).toBeHidden()
		const undone = boardActionSaved(page, 'update', '"description":"Agreed text"')
		save.release()
		await undone
		await save.landed
		expect((await saved()).description).toBe('Agreed text')
		await expect.poll(() => storedDrafts(page)).toEqual([])
	})

	test('is saved undone for a picked value too, the card closed', async ({ page }) => {
		const { projectId, saved } = await setup(page, { type: 'feature', points: 1 })
		await openBoard(page, projectId)
		await story(page, 'Checkout').click()
		const points = page.getByRole('combobox', { name: 'Points' })
		const pick = async (option: RegExp) => {
			await points.click()
			await page.getByRole('option', { name: option }).click()
		}
		const save = await holdSave(page, 'points', '2')
		await pick(/^2\b/)
		await save.sent
		await pick(/^1\b/)
		await page.getByRole('button', { name: 'Collapse story' }).click()
		await expect(points).toBeHidden()
		const undone = boardActionSaved(page, 'update', '"points":"1"')
		save.release()
		await undone
		await save.landed
		expect((await saved()).points).toBe(1)
	})

	test('gives way to another value picked once the card is open again', async ({ page }) => {
		const { projectId, saved } = await setup(page, { type: 'feature', points: 1 })
		await openBoard(page, projectId)
		await story(page, 'Checkout').click()
		const points = page.getByRole('combobox', { name: 'Points' })
		const pick = async (option: RegExp) => {
			await points.click()
			await page.getByRole('option', { name: option }).click()
		}
		const save = await holdSave(page, 'points', '2', 'answer')
		await pick(/^2\b/)
		await save.landed
		await pick(/^1\b/)
		await page.getByRole('button', { name: 'Collapse story' }).click()
		await expect(points).toBeHidden()
		await story(page, 'Checkout').click()
		await expect.soft(points).toHaveText('1')
		await pick(/^4\b/)
		save.release()
		await page.waitForTimeout(2_000)
		expect((await saved()).points).toBe(4)
		await expect(points).toHaveText('4')
	})

	test('gives way to the same title typed again once the card is open again', async ({ page }) => {
		const { projectId, saved } = await setup(page)
		await openBoard(page, projectId)
		await story(page, 'Checkout').click()
		const title = page.getByLabel('Story title')
		const save = await holdSave(page, 'title', 'Checkout flow')
		await title.fill('Checkout flow')
		await title.blur()
		await save.sent
		await title.fill('Checkout')
		await page.getByRole('button', { name: 'Collapse story' }).click()
		await expect(title).toBeHidden()
		await story(page, 'Checkout').click()
		await expect.soft(title).toHaveValue('Checkout')
		await title.fill('Checkout flow')
		await title.blur()
		const landed = boardActionSaved(page, 'update', '"title":"Checkout flow"')
		save.release()
		await landed
		await page.waitForTimeout(1_000)
		expect((await saved()).title).toBe('Checkout flow')
		await expect(title).toHaveValue('Checkout flow')
	})
})

test.describe('Typing is never lost', () => {
	test('a description and title being typed are saved on the way out with Back', async ({ page }) => {
		const { projectId, saved } = await setup(page)
		await page.goto('/tracker?list')
		await waitForHydration(page)
		await page.locator(`a[href="/tracker/${projectId}"]`).first().click()
		await story(page, 'Checkout').click()
		await page.getByLabel('Story title').fill('Checkout flow')
		await typeDescription(page, 'Typed, then Back')
		await page.goBack()
		await expect.poll(async () => (await saved()).description).toBe('Typed, then Back')
		expect((await saved()).title).toBe('Checkout flow')
	})

	test('a description being typed survives a reload', async ({ page }) => {
		const { projectId, saved } = await setup(page)
		await page.goto(`/tracker/${projectId}`)
		await waitForHydration(page)
		await story(page, 'Checkout').click()
		await typeDescription(page, 'Typed, then reloaded')
		await page.reload()
		await waitForHydration(page)
		if (!(await page.getByRole('button', { name: 'Collapse story' }).isVisible())) await story(page, 'Checkout').click()
		await expect(page.getByText('Typed, then reloaded')).toBeVisible()
		await expect.poll(async () => (await saved()).description).toBe('Typed, then reloaded')
	})

	test('typing that could not be saved comes back when the story opens again, then saves', async ({ page }) => {
		const { projectId, saved } = await setup(page)
		await page.goto(`/tracker/${projectId}`)
		await waitForHydration(page)
		await story(page, 'Checkout').click()
		await page.route(/\/tracker\/[^/]+\.data/, route => (route.request().method() === 'POST' ? route.abort() : route.fallback()))
		await typeDescription(page, 'Typed offline')
		await comment(page).fill('Half a thought')
		await page.getByRole('button', { name: 'Collapse story' }).click()
		await expect(comment(page)).toBeHidden()
		expect((await saved()).description).toBe('')

		await page.reload()
		await waitForHydration(page)
		await story(page, 'Checkout').click()
		await expect(description(page)).toHaveValue('Typed offline')
		await expect(comment(page)).toHaveValue('Half a thought')
		// Opening it tried once more; until the card says that failed, leaving the field sends nothing new
		await expect(page.getByRole('status').filter({ hasText: 'Description Not saved' })).toBeVisible()

		await page.unrouteAll()
		const done = boardActionSaved(page, 'update')
		await description(page).focus()
		await description(page).blur()
		await done
		await expect.poll(async () => (await saved()).description).toBe('Typed offline')
		// Saved, so nothing is left to restore
		await page.reload()
		await waitForHydration(page)
		expect(await storedDrafts(page)).toEqual([expect.stringMatching(/:comment$/)])
	})

	test('a half-written comment survives closing the card and Back, and is never posted for you', async ({ page }) => {
		const { projectId, saved } = await setup(page)
		await page.goto(`/tracker/${projectId}`)
		await waitForHydration(page)
		await story(page, 'Checkout').click()
		await comment(page).fill('I think we should')
		await page.getByRole('button', { name: 'Collapse story' }).click()
		await story(page, 'Checkout').click()
		await expect(comment(page)).toHaveValue('I think we should')
		await page.goto('/tracker?list')
		await page.goto(`/tracker/${projectId}`)
		await waitForHydration(page)
		await story(page, 'Checkout').click()
		await expect(comment(page)).toHaveValue('I think we should')
		expect((await saved()).comments).toEqual([])

		await comment(page).press('ControlOrMeta+Enter')
		await expect(page.getByLabel('Comments').getByText('I think we should')).toBeVisible()
		await expect(comment(page)).toHaveValue('')
		await expect.poll(async () => (await saved()).comments).toHaveLength(1)
	})

	test('a live update that moves the card keeps the text, the cursor and the focus', async ({ page }) => {
		const { projectId, change, saved } = await setup(page, { state: 'unstarted' })
		await openBoard(page, projectId)
		await story(page, 'Checkout').click()
		await typeDescription(page, 'Typed while it moves')
		await page.keyboard.press('ArrowLeft')
		await change({ state: 'unscheduled' })
		await expect(page.locator('[data-column="icebox-column"]').getByLabel('Story title')).toBeVisible({ timeout: 5_000 })
		await expect(description(page)).toBeFocused()
		await page.keyboard.type('!')
		await expect(description(page)).toHaveValue('Typed while it move!s')

		// Accepted: the open card stays where it can be seen until it is closed
		await change({ state: 'unstarted' })
		await change({ state: 'accepted' })
		await expect(page.getByRole('combobox', { name: 'State' })).toHaveText('Accepted', { timeout: 5_000 })
		await expect(description(page)).toBeFocused()
		const done = boardActionSaved(page, 'update')
		await description(page).blur()
		await done
		expect((await saved()).description).toBe('Typed while it move!s')
	})

	test('a description someone else changed meanwhile is never overwritten: both are kept until you pick', async ({ page }) => {
		const { projectId, change, saved } = await setup(page, { description: 'First version' })
		await openBoard(page, projectId)
		await story(page, 'Checkout').click()
		await typeDescription(page, ' and mine')
		await change({ description: 'Their version' })
		const note = page.getByRole('group', { name: 'Description draft' })
		await expect(note.getByText('Their version')).toBeVisible({ timeout: 5_000 })
		await expect(description(page)).toHaveValue('First version and mine')

		// Leaving the field, the card or the page saves nothing over theirs
		await description(page).blur()
		await page.getByRole('button', { name: 'Collapse story' }).click()
		await page.reload()
		await waitForHydration(page)
		await story(page, 'Checkout').click()
		await expect(description(page)).toHaveValue('First version and mine')
		await expect(page.getByRole('status').filter({ hasText: 'Draft' })).toBeVisible()
		expect((await saved()).description).toBe('Their version')

		const done = boardActionSaved(page, 'update')
		await note.getByRole('button', { name: 'Save draft' }).click()
		await done
		await expect(note).toBeHidden()
		expect((await saved()).description).toBe('First version and mine')
	})

	test('a save the board sent before hearing of someone else’s change is refused, and Use this takes theirs', async ({
		page,
	}) => {
		const { projectId, change, saved } = await setup(page)
		await page.routeWebSocket(/\/live$/, () => {})
		await page.goto(`/tracker/${projectId}`)
		await waitForHydration(page)
		await story(page, 'Checkout').click()
		await page.getByLabel('Story title').fill('My title')
		await change({ title: 'Their title' })
		await page.getByLabel('Story title').blur()
		const note = page.getByRole('group', { name: 'Title draft' })
		await expect(note.getByText('Their title')).toBeVisible()
		await expect(page.getByLabel('Story title')).toHaveValue('My title')
		expect((await saved()).title).toBe('Their title')
		await note.getByRole('button', { name: 'Use this' }).click()
		await expect(page.getByLabel('Story title')).toHaveValue('Their title')
		await expect(note).toBeHidden()
	})

	test('text saved as the page closed, then reverted by someone else, waits for you to pick', async ({ page }) => {
		const { projectId, change, saved } = await setup(page, { description: 'Agreed text' })
		await openBoard(page, projectId)
		await story(page, 'Checkout').click()
		await typeDescription(page, ', and mine')
		// A full page load, as closing the tab would be
		await page.goto('/tracker?list')
		await expect.poll(async () => (await saved()).description).toBe('Agreed text, and mine')
		await change({ description: 'Agreed text' })

		await openBoard(page, projectId)
		await story(page, 'Checkout').click()
		const note = page.getByRole('group', { name: 'Description draft' })
		await expect(note.getByText('Agreed text', { exact: true })).toBeVisible()
		await expect(description(page)).toHaveValue('Agreed text, and mine')
		await description(page).click()
		await description(page).blur()
		await page.getByRole('button', { name: 'Collapse story' }).click()
		await page.waitForTimeout(1_000)
		expect((await saved()).description).toBe('Agreed text')

		await story(page, 'Checkout').click()
		await note.getByRole('button', { name: 'Use this' }).click()
		await expect(note).toBeHidden()
		await expect(page.locator('.prose').getByText('Agreed text', { exact: true })).toBeVisible()
	})

	test('a closing save that failed is never dropped, even when the story has changed since', async ({ page }) => {
		const { projectId, change, saved } = await setup(page, { description: 'Agreed text' })
		await openBoard(page, projectId)
		await story(page, 'Checkout').click()
		await page.route(/\/tracker\/[^/]+\.data/, route => (route.request().method() === 'POST' ? route.abort() : route.fallback()))
		await typeDescription(page, ', and mine')
		await page.getByRole('button', { name: 'Collapse story' }).click()
		await page.goto('/tracker?list')
		await page.unrouteAll()
		await change({ state: 'started' })

		await openBoard(page, projectId)
		await story(page, 'Checkout').click()
		await expect(description(page)).toHaveValue('Agreed text, and mine')
		const done = boardActionSaved(page, 'update')
		await page.getByRole('group', { name: 'Description draft' }).getByRole('button', { name: 'Save draft' }).click()
		await done
		expect((await saved()).description).toBe('Agreed text, and mine')
	})

	test('a comment that fails to send stays in the box with the error', async ({ page }) => {
		const { projectId, saved } = await setup(page)
		await page.goto(`/tracker/${projectId}`)
		await waitForHydration(page)
		await story(page, 'Checkout').click()
		await page.route(/\/tracker\/[^/]+\.data/, route => (route.request().method() === 'POST' ? route.abort() : route.fallback()))
		await comment(page).fill('Please keep me')
		await comment(page).press('ControlOrMeta+Enter')
		await expect(page.getByRole('alert').filter({ hasText: 'Not saved' })).toBeVisible()
		await expect(comment(page)).toHaveValue('Please keep me')

		await page.unrouteAll()
		await page.getByRole('button', { name: 'Comment', exact: true }).click()
		await expect(page.getByLabel('Comments').getByText('Please keep me')).toBeVisible()
		await expect(comment(page)).toHaveValue('')
		await expect.poll(async () => (await saved()).comments).toHaveLength(1)
	})
})
