import { test, expect, type Locator, type Page } from '@playwright/test'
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
const Saved = z.object({ title: z.string(), description: z.string(), comments: z.array(z.object({ content: z.string() })) })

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

async function typeDescription(page: Page, text: string): Promise<void> {
	await page.getByRole('button', { name: 'Edit description' }).click()
	await description(page).click()
	await page.keyboard.press('ControlOrMeta+End')
	await page.keyboard.type(text)
}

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
		if (!(await page.getByRole('button', { name: 'Close story' }).isVisible())) await story(page, 'Checkout').click()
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
		await page.getByRole('button', { name: 'Close story' }).click()
		await expect(comment(page)).toBeHidden()
		expect((await saved()).description).toBe('')

		await page.reload()
		await waitForHydration(page)
		await story(page, 'Checkout').click()
		await expect(description(page)).toHaveValue('Typed offline')
		await expect(comment(page)).toHaveValue('Half a thought')

		await page.unrouteAll()
		const done = boardActionSaved(page, 'update')
		await description(page).focus()
		await description(page).blur()
		await done
		await expect.poll(async () => (await saved()).description).toBe('Typed offline')
		// Saved, so nothing is left to restore
		await page.reload()
		await waitForHydration(page)
		expect(await page.evaluate(() => Object.keys(localStorage).filter(key => key.startsWith('draft:')))).toEqual([
			expect.stringMatching(/:comment$/),
		])
	})

	test('a half-written comment survives closing the card and Back, and is never posted for you', async ({ page }) => {
		const { projectId, saved } = await setup(page)
		await page.goto(`/tracker/${projectId}`)
		await waitForHydration(page)
		await story(page, 'Checkout').click()
		await comment(page).fill('I think we should')
		await page.getByRole('button', { name: 'Close story' }).click()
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
		expect((await saved()).comments).toHaveLength(1)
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
		await page.getByRole('button', { name: 'Close story' }).click()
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
		await page.getByRole('button', { name: 'Close story' }).click()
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
		await page.getByRole('button', { name: 'Close story' }).click()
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
		expect((await saved()).comments).toHaveLength(1)
	})
})
