import { expect, test, type Page } from '@playwright/test'
import { z } from 'zod'
import { createApiKey, createProject, mcp, reloadInPlace, signupFreshUser, waitForHydration, searchFor } from '../utils/fixtures'

const Created = z.object({ id: z.string(), number: z.number() })

const box = (page: Page) => page.getByLabel('Search stories')
const results = (page: Page) => page.getByRole('region', { name: 'Search results' })
const rows = (page: Page) => results(page).getByRole('listitem')
const card = (page: Page, title: string) => page.getByRole('button', { name: `Story: ${title}` })

async function setup(page: Page): Promise<string> {
	await signupFreshUser(page)
	const projectId = await createProject(page, 'Search')
	const key = await createApiKey(page)
	const create = async (title: string, args: Record<string, unknown>) =>
		Created.parse(await mcp(page, key, 'create_story', { projectId, title, ...args }))
	const paid = await create('Take card payments', { state: 'accepted' })
	await mcp(page, key, 'add_comment', { projectId, storyId: paid.id, content: 'Waiting on the walrus' })
	await create('Card reader', { state: 'started' })
	await create('Card design', {})
	await create('Send invoices', { description: 'Not by card' })
	const board = `/tracker/${projectId}`
	await page.goto(board)
	await waitForHydration(page)
	return board
}

test.describe('Board search', () => {
	test('finds stories everywhere, opens a finished one, and Back returns to the results', async ({ page }) => {
		const board = await setup(page)
		await page.keyboard.press('/')
		await expect(box(page)).toBeFocused()
		await page.keyboard.type('card')
		await page.getByRole('option', { name: 'All 3 stories' }).click()
		await expect(rows(page)).toHaveText([
			/Card reader.*In Current, started/,
			/Card design.*In the Icebox$/,
			/Send invoices.*In the Icebox, found in its description$/,
		])
		await expect(page).toHaveURL(`${board}?q=card`)

		await results(page).getByRole('button', { name: 'Show 1 accepted story too' }).click()
		await expect(rows(page)).toHaveCount(4)
		await expect(rows(page).last()).toHaveText(/Take card payments.*In Done/)

		await rows(page).last().getByRole('button').click()
		await expect(page).toHaveURL(`${board}?view=done&story=1`)
		await expect(card(page, 'Take card payments').getByLabel('Story title')).toHaveValue('Take card payments')
		await expect(results(page)).toBeHidden()
		await expect(box(page)).toHaveValue('')

		await page.goBack()
		await expect(rows(page)).toHaveCount(4)
		await expect(box(page)).toHaveValue('includedone:true card')
		await expect(rows(page).last().getByRole('button')).toBeFocused()

		// The address is the search, so a reload or a shared link shows it
		await reloadInPlace(page)
		await expect(rows(page)).toHaveCount(4)

		// Esc clears it from anywhere, back to the board it began on
		await page.keyboard.press('Escape')
		await expect(results(page)).toBeHidden()
		await expect(page).toHaveURL(board)
		await expect(box(page)).toHaveValue('')
		await expect(card(page, 'Card design')).toBeVisible()
	})

	test('a story opened right after typing stays open, and typing over an open one still searches', async ({ page }) => {
		const board = await setup(page)
		await box(page).fill('invoices')
		// In the page, so it lands before the pause that starts the search
		await card(page, 'Card design').getByText('Card design', { exact: true }).dispatchEvent('click')
		await expect(card(page, 'Card design').getByLabel('Story title')).toBeVisible()
		await page.waitForTimeout(600)
		await expect(page).toHaveURL(`${board}?story=3`)
		await expect(card(page, 'Card design').getByLabel('Story title')).toBeVisible()
		await expect(box(page)).toHaveValue('')

		await box(page).fill('invoices')
		await page.getByRole('option', { name: /Send invoices/ }).click()
		await expect(page).toHaveURL(`${board}?story=4`)
		await expect(card(page, 'Send invoices').getByLabel('Story title')).toBeVisible()
	})

	test('an answer that comes late never shows under a newer search', async ({ page }) => {
		await setup(page)
		let release = () => {}
		const held = new Promise<void>(resolve => (release = resolve))
		await page.route(/\/search\.data\?.*q=invoices/, async route => {
			await held
			// The page may have given up on it already
			await route.continue().catch(() => {})
		})
		const asked = page.waitForRequest(/\/search\.data\?.*q=invoices/)
		await searchFor(page, 'invoices')
		await asked
		await expect(results(page).getByRole('status')).toHaveText('Searching')

		await box(page).fill('walrus includedone:true')
		await expect(rows(page)).toHaveText([/Take card payments/])
		release()
		await page.waitForTimeout(500)
		await expect(rows(page)).toHaveText([/Take card payments/])

		// Typing on hides the answer to what was typed before
		await page.route(/\/search\.data\?.*q=reader/, () => {})
		const waiting = page.waitForRequest(/\/search\.data\?.*q=reader/)
		await box(page).fill('reader')
		await expect(rows(page)).toHaveCount(0)
		// Nor does it come back while the server works on the new one
		await waiting
		await page.waitForTimeout(300)
		await expect(rows(page)).toHaveCount(0)
		await box(page).fill('nothing here')
		await expect(results(page).getByRole('status')).toHaveText('No stories match nothing here')
		// "payments" is only in a finished story, so it says that instead of nothing
		await box(page).fill('payments')
		await expect(results(page).getByRole('status')).toHaveText('Only accepted stories match payments')
		await results(page).getByRole('button', { name: 'Show 1 accepted story' }).click()
		await expect(rows(page)).toHaveText([/Take card payments.*In Done/])
	})

	test('offers a few searches in the empty box, and the rest one step away', async ({ page }) => {
		await setup(page)
		const examples = page.getByRole('group', { name: 'Example searches' })
		await expect(examples).toHaveCount(0)
		await page.keyboard.press('/')
		await expect(examples.getByRole('option')).toHaveCount(3)
		await examples.getByRole('option', { name: 'mywork:' }).click()
		await expect(examples).toHaveCount(0)
		await expect(box(page)).toHaveValue('mywork:')
		await expect(page.getByRole('group', { name: 'Stories' }).getByRole('option')).toHaveText([/Card reader/])

		await page.getByRole('button', { name: 'Clear search' }).click()
		await box(page).focus()
		await page.getByRole('option', { name: 'All searches' }).click()
		await expect(page.getByRole('dialog', { name: 'Search' }).getByText('includedone:true')).toBeVisible()
		await page.keyboard.press('Escape')
		await expect(page.getByRole('dialog', { name: 'Search' })).toBeHidden()
		await page.keyboard.press('?')
		await expect(page.getByRole('dialog', { name: 'Keyboard shortcuts' })).not.toContainText('includedone')
	})

	test('a result follows a change made elsewhere', async ({ page }) => {
		const board = await setup(page)
		await searchFor(page, 'design')
		await expect(rows(page)).toHaveText([/Card design.*In the Icebox/])
		const other = await page.context().newPage()
		await other.goto(`${board}?story=3`)
		await waitForHydration(other)
		const open = card(other, 'Card design')
		await open.getByLabel('Story title').fill('Card artwork')
		await open.getByLabel('Story title').press('Enter')
		await card(other, 'Card artwork').getByRole('button', { name: 'To backlog' }).click()
		await expect(rows(page)).toHaveText([/Card artwork.*In (Current|the Backlog)/])
	})

	test("works on a phone, over the board's top bar", async ({ page, browserName }) => {
		// Safari never sees the dev server's CSS; on the built one this passes in WebKit too
		test.skip(browserName === 'webkit' && !process.env.PLAYWRIGHT_BASE_URL, "WebKit misses class changes in the dev server's CSS")
		await page.setViewportSize({ width: 375, height: 667 })
		const board = await setup(page)
		const openSearch = page.getByRole('button', { name: 'Search', exact: true })
		await expect(box(page)).toBeHidden()
		await openSearch.click()
		await expect(box(page)).toBeFocused()
		await page.getByRole('button', { name: 'All searches' }).click()
		const help = page.getByRole('dialog', { name: 'Search' })
		await expect(help.getByText('includedone:true')).toBeVisible()
		await page.keyboard.press('Escape')
		await expect(help).toBeHidden()
		await expect(box(page)).toBeHidden()

		await openSearch.click()
		await box(page).fill('state:unscheduled card')
		await expect(rows(page)).toHaveCount(2)
		expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375)
		await rows(page).first().getByRole('button').click()
		await expect(page).toHaveURL(`${board}?story=3`)
		await expect(card(page, 'Card design').getByLabel('Story title')).toBeInViewport()
		await page.goBack()
		await expect(rows(page)).toHaveCount(2)
		// One step back is the board, however much was typed
		await box(page).fill('state:unscheduled invoices')
		await expect(rows(page)).toHaveCount(1)
		await page.goBack()
		await expect(page).toHaveURL(board)
		await expect(box(page)).toBeHidden()
		await page.goForward()
		await expect(rows(page)).toHaveCount(1)
		await page.getByRole('button', { name: 'Clear search' }).click()
		await expect(page).toHaveURL(board)
	})
})
