import { expect, test, type Locator, type Page, type Request } from '@playwright/test'
import { z } from 'zod'
import {
	boardActionSaved,
	clipboardText,
	createApiKey,
	createProject,
	isBoardLoad,
	mcp,
	openBoard,
	patchBoards,
	signupFreshUser,
	waitForHydration,
} from '../utils/fixtures'

// The board comes without descriptions. While an open story's is missing nothing may be typed, ticked or saved over it

const story = (page: Page, title: string): Locator => page.getByRole('button', { name: `Story: ${title}`, exact: true })
const editor = (page: Page): Locator => page.getByRole('textbox', { name: 'Description' })
const edit = (page: Page): Locator => page.getByRole('button', { name: 'Edit description' })
const text = (page: Page, words: string): Locator => page.locator('.prose').getByText(words, { exact: true })
const loading = (page: Page): Locator => page.getByRole('status', { name: 'Loading description' })
const collapse = (page: Page): Locator => page.getByRole('button', { name: 'Collapse story' })
const DESCRIPTIONS = /\/descriptions\?/
const CHANGED = /\/changed\.data/
const Id = z.object({ id: z.string() })
const Saved = z.object({ title: z.string(), description: z.string() })

const TASKS = 'Agreed words\n\n- [ ] Ship it\n- [x] Name it'

async function setup(page: Page, description = TASKS) {
	await signupFreshUser(page)
	const projectId = await createProject(page, `Descriptions ${Date.now()}`)
	await waitForHydration(page)
	const key = await createApiKey(page)
	const create = async (args: Record<string, unknown>) =>
		Id.parse(await mcp(page, key, 'create_story', { projectId, ...args })).id
	const storyId = await create({ title: 'Checkout', type: 'chore', state: 'unstarted', description })
	return {
		projectId,
		create,
		saved: async () => Saved.parse(await mcp(page, key, 'get_story', { projectId, storyId })),
		change: (args: Record<string, unknown>) => mcp(page, key, 'update_story', { projectId, storyId, ...args }),
	}
}

/** Holds every request for descriptions until released; its answer is what the server had when it was asked. */
async function holdDescriptions(page: Page): Promise<() => Promise<void>> {
	const gate = Promise.withResolvers<void>()
	await page.route(DESCRIPTIONS, async route => {
		const response = await route.fetch().catch(() => null)
		await gate.promise
		await (response ? route.fulfill({ response }) : route.abort()).catch(() => {})
	})
	return async () => {
		gate.resolve()
		await page.unroute(DESCRIPTIONS)
	}
}

const failDescriptions = (page: Page) => page.route(DESCRIPTIONS, route => route.abort())

/** Whether the page says these words at any moment from here on, however briefly. */
async function watchFor(page: Page, words: string): Promise<() => Promise<boolean>> {
	const seen = await page.evaluateHandle(wanted => {
		const watch = { seen: false }
		const look = () => {
			const fields = [...document.querySelectorAll('textarea')].map(field => field.value)
			watch.seen ||= [document.body.textContent, ...fields].some(said => said.includes(wanted))
		}
		new MutationObserver(look).observe(document.body, { subtree: true, childList: true, characterData: true })
		look()
		return watch
	}, words)
	return () => seen.evaluate(watch => watch.seen)
}

/** Every save sent from here on that says anything about a description. */
function descriptionSaves(page: Page): string[] {
	const saves: string[] = []
	page.on('request', (r: Request) => {
		const json = r.method() === 'POST' ? (new URLSearchParams(r.postData() ?? '').get('json') ?? '') : ''
		if (json.includes('"description"') || json.includes('"toggleTask"')) saves.push(json)
	})
	return saves
}

async function expectWaiting(page: Page): Promise<void> {
	await expect(page.getByLabel('Story title')).toBeVisible()
	await expect(page.getByRole('combobox', { name: 'State' })).toBeEnabled()
	await expect(edit(page)).toBeDisabled()
	await expect(editor(page)).toBeHidden()
	await expect(page.getByText('Click to add a description')).toBeHidden()
	await expect(page.locator('[data-story-number] .prose')).toHaveCount(0)
}

test.describe('Descriptions load after the board', () => {
	test('those on screen come in one request, open at once, and stay readable offline', async ({ page }) => {
		const { projectId, create } = await setup(page)
		for (let i = 1; i <= 6; i++) await create({ title: `Idea ${i}`, type: 'chore', description: `Words ${i}` })
		const asked: string[] = []
		page.on('request', r => DESCRIPTIONS.test(r.url()) && asked.push(r.url()))
		const answered = page.waitForResponse(r => DESCRIPTIONS.test(r.url()))
		const html = (await (await page.goto(`/tracker/${projectId}`))?.text()) ?? ''
		expect(html).toContain('Checkout')
		expect(html).not.toMatch(/Agreed words|Words 1/)
		await waitForHydration(page)
		await expect(story(page, 'Checkout').getByLabel('1 of 2 tasks done')).toBeVisible()
		await (await answered).finished()
		expect(asked).toHaveLength(1)
		expect(new URL(asked[0]).searchParams.getAll('story')).toHaveLength(7)

		// The dev server's comments code can't load ahead as a build's does, so a first story opens while it still can
		await story(page, 'Idea 1').click({ position: { x: 70, y: 16 } })
		await expect(page.getByText('No comments yet')).toBeVisible()
		await collapse(page).click()

		await page.context().setOffline(true)
		await story(page, 'Idea 3').click({ position: { x: 70, y: 16 } })
		await expect(text(page, 'Words 3')).toBeVisible()
		await collapse(page).click()
		await story(page, 'Checkout').click()
		await expect(text(page, 'Agreed words')).toBeVisible()
		expect(asked).toHaveLength(1)
		await page.context().setOffline(false)
	})

	test('none is asked for with Save-Data on until its story opens', async ({ page }) => {
		const { projectId } = await setup(page)
		await page.addInitScript(() => Object.defineProperty(navigator, 'connection', { value: { saveData: true } }))
		let asked = 0
		page.on('request', r => void (DESCRIPTIONS.test(r.url()) && asked++))
		await openBoard(page, projectId)
		await story(page, 'Checkout').hover()
		await page.waitForTimeout(500)
		expect(asked).toBe(0)
		await story(page, 'Checkout').click()
		await expect(text(page, 'Agreed words')).toBeVisible()
		expect(asked).toBe(1)
	})

	test('a link to a story has its description in the page itself', async ({ page }) => {
		const { projectId } = await setup(page)
		const res = await page.request.get(`/tracker/${projectId}?story=1`)
		expect(await res.text()).toMatch(/<p[^>]*>Agreed words<\/p>/)
	})
})

test.describe('While a description is missing', () => {
	test('the rest of the card works, and nothing can be typed, ticked or saved over it', async ({ page }) => {
		const { projectId, saved } = await setup(page)
		const saves = descriptionSaves(page)
		const release = await holdDescriptions(page)
		await openBoard(page, projectId)
		await story(page, 'Checkout').click()
		await expect(loading(page)).toBeVisible()
		await expectWaiting(page)
		// Where the text goes is not a button either
		await loading(page).click()
		await expect(editor(page)).toBeHidden()

		const renamed = boardActionSaved(page, 'update', '"title":"Checkout page"')
		await page.getByLabel('Story title').fill('Checkout page')
		await page.getByLabel('Story title').press('Enter')
		await renamed
		await collapse(page).click()
		await expect(page).toHaveURL(`/tracker/${projectId}`)
		await page.reload()
		await waitForHydration(page)
		expect(saves).toEqual([])
		expect(await saved()).toEqual({ title: 'Checkout page', description: TASKS })

		// Once it is here everything works, from the text as it is
		await story(page, 'Checkout page').click()
		await expect(loading(page)).toBeVisible()
		await release()
		await expect(text(page, 'Agreed words')).toBeVisible()
		const ticked = boardActionSaved(page, 'toggleTask')
		await page.locator('.prose input[type=checkbox]').first().click()
		await ticked
		await edit(page).click()
		await expect(editor(page)).toHaveValue(TASKS.replace('[ ]', '[x]'))
		await editor(page).fill(`${TASKS.replace('[ ]', '[x]')}\n\nMore`)
		const written = boardActionSaved(page, 'update', 'More')
		await editor(page).blur()
		await written
		expect((await saved()).description).toBe(`${TASKS.replace('[ ]', '[x]')}\n\nMore`)
	})

	test('a comment being typed stays where it is when the text arrives above it', async ({ page }) => {
		const { projectId } = await setup(page, 'A long line.\n\n'.repeat(20))
		const release = await holdDescriptions(page)
		await openBoard(page, projectId)
		await story(page, 'Checkout').click()
		await expect(page.getByText('No comments yet')).toBeVisible()
		const box = page.getByRole('textbox', { name: 'New comment' })
		await box.fill('Half a thought')
		const before = (await box.boundingBox())?.y ?? NaN
		await release()
		await expect(text(page, 'A long line.')).toHaveCount(20)
		await expect(box).toBeFocused()
		expect(Math.abs(((await box.boundingBox())?.y ?? NaN) - before)).toBeLessThanOrEqual(1)
	})

	test('a draft typed earlier waits, then is compared with the text that arrives', async ({ page }) => {
		const { projectId, change, saved } = await setup(page, 'First words')
		await openBoard(page, projectId)
		await story(page, 'Checkout').click()
		await page.route(/\/tracker\/[^/]+\.data/, route => (route.request().method() === 'POST' ? route.abort() : route.fallback()))
		await edit(page).click()
		await editor(page).fill('First words, and mine')
		await collapse(page).click()
		await page.goto('/tracker?list')
		await page.unrouteAll()
		await change({ description: 'Their words' })

		const saves = descriptionSaves(page)
		const release = await holdDescriptions(page)
		await openBoard(page, projectId)
		await story(page, 'Checkout').click()
		await expect(loading(page)).toBeVisible()
		await expectWaiting(page)
		await collapse(page).click()
		await story(page, 'Checkout').click()
		await expect(loading(page)).toBeVisible()

		await release()
		const note = page.getByRole('group', { name: 'Description draft' })
		await expect(note.getByText('Their words')).toBeVisible()
		await expect(editor(page)).toHaveValue('First words, and mine')
		expect(saves).toEqual([])
		expect((await saved()).description).toBe('Their words')
		const done = boardActionSaved(page, 'update')
		await note.getByRole('button', { name: 'Save draft' }).click()
		await done
		expect((await saved()).description).toBe('First words, and mine')
	})

	test('a change made meanwhile shows, and the older text landing late does not', async ({ page }) => {
		const { projectId, change } = await setup(page, 'First words')
		const release = await holdDescriptions(page)
		await openBoard(page, projectId)
		await story(page, 'Checkout').click()
		await expect(loading(page)).toBeVisible()
		await change({ description: 'Second words' })
		// It comes with the board's own reload
		await expect(text(page, 'Second words')).toBeVisible({ timeout: 5_000 })
		await release()
		await page.waitForTimeout(500)
		await expect(text(page, 'Second words')).toBeVisible()
		await expect(edit(page)).toBeEnabled()
	})

	test('a story changed since its text loaded never opens with the old one', async ({ page }) => {
		test.skip(process.env.VITE_PATCH_BOARDS === '1', 'A patched board is sent the new text: the next test')
		const { projectId, change } = await setup(page, 'First words')
		const first = page.waitForResponse(r => DESCRIPTIONS.test(r.url()))
		await openBoard(page, projectId)
		await (await first).finished()
		const release = await holdDescriptions(page)
		const reloaded = page.waitForResponse(r => isBoardLoad(r.request()))
		await change({ description: 'Second words', title: 'Checkout page' })
		await (await reloaded).finished()
		await story(page, 'Checkout page').click()
		await expect(loading(page)).toBeVisible()
		await expectWaiting(page)
		await release()
		await expect(text(page, 'Second words')).toBeVisible()
	})

	test('nor on a patched board, which is sent the new text with the change', async ({ page, context }) => {
		await patchBoards(context)
		const { projectId, change } = await setup(page, 'First words')
		const first = page.waitForResponse(r => DESCRIPTIONS.test(r.url()))
		await openBoard(page, projectId)
		await (await first).finished()
		const wasShown = await watchFor(page, 'First words')
		const loads: string[] = []
		page.on('request', r => void (isBoardLoad(r) && !CHANGED.test(r.url()) && loads.push(r.url())))
		const patched = page.waitForResponse(CHANGED)
		await change({ description: 'Second words', title: 'Checkout page' })
		await (await patched).finished()
		await story(page, 'Checkout page').click()
		await expect(text(page, 'Second words')).toBeVisible()
		await expect(edit(page)).toBeEnabled()
		expect(await wasShown()).toBe(false)
		// Or it was no patched board
		expect(loads).toEqual([])
	})
})

test.describe('A description that fails to load', () => {
	test('says so in the card, saves nothing, and can be tried again', async ({ page }) => {
		const { projectId, change, saved } = await setup(page, 'First words')
		await change({ description: 'Second words' })
		const saves = descriptionSaves(page)
		await failDescriptions(page)
		await openBoard(page, projectId)
		await story(page, 'Checkout').click()
		const retry = page.getByRole('button', { name: 'Not loaded. Try again' })
		await expect(retry).toBeVisible()
		await expectWaiting(page)
		await page.getByRole('button', { name: 'History' }).click()
		const revert = page.getByRole('button', { name: /^Revert: .*description/ })
		await expect(revert).toBeDisabled()
		await retry.click()
		await expect(retry).toBeVisible()
		await collapse(page).click()
		expect(saves).toEqual([])
		expect((await saved()).description).toBe('Second words')
		// The closed card on screen asks for it again, and fails too
		await page.waitForTimeout(500)

		await story(page, 'Checkout').click()
		await expect(retry).toBeVisible()
		await page.unroute(DESCRIPTIONS)
		await retry.click()
		await expect(text(page, 'Second words')).toBeVisible()
		await page.getByRole('button', { name: 'History' }).click()
		const reverted = boardActionSaved(page, 'revert')
		await revert.click()
		await reverted
		await expect(text(page, 'First words')).toBeVisible()
	})

	test('is never left out of a copy', async ({ page }) => {
		const { projectId } = await setup(page, 'First words')
		await failDescriptions(page)
		await openBoard(page, projectId)
		await page.getByRole('checkbox', { name: 'Select story' }).first().click()
		await page.evaluate(() => navigator.clipboard.writeText('Something else'))
		await page.getByRole('button', { name: 'Copy for LLM' }).click()
		await expect(page.getByText('The descriptions did not load. Please try again.', { exact: true })).toBeVisible()
		expect(await clipboardText(page)).toBe('Something else')
		await page.unroute(DESCRIPTIONS)
		await page.getByRole('button', { name: 'Copy for LLM' }).click()
		await expect(page.getByText('Copied to clipboard', { exact: true })).toBeVisible()
		expect(await clipboardText(page)).toContain('First words')
	})
})
