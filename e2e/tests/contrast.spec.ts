import { appendFileSync } from 'node:fs'
import { expect, test, type Page } from '@playwright/test'
import { describeFaint, measureContrast, tooFaint } from '../utils/contrast'
import { contrastBoard } from '../utils/contrastBoard'
import { PROJECT_URL, signupFreshUser, waitForHydration } from '../utils/fixtures'

const SIZES = [
	{ name: 'desktop', width: 1280, height: 800 },
	{ name: 'phone', width: 390, height: 844 },
]

// CONTRAST_REPORT=<file> also writes what was measured on each page there, one JSON line per page
const REPORT = process.env.CONTRAST_REPORT

async function check(page: Page, name: string, faint: string[]) {
	const items = await measureContrast(page)
	if (REPORT) appendFileSync(REPORT, `${JSON.stringify({ name, items })}\n`)
	expect(items.length, `${name} has something to measure`).toBeGreaterThan(5)
	faint.push(...describeFaint(tooFaint(items)).map(line => `${name}: ${line}`))
}

async function open(page: Page, path: string) {
	await page.goto(path)
	await waitForHydration(page)
}

// Phones keep the sidebar in a drawer
async function openFromMenu(page: Page, board: string, name: RegExp) {
	await open(page, board)
	const menu = page.getByRole('button', { name: 'Open navigation menu' })
	if (await menu.isVisible()) await menu.click()
	await page.getByRole('button', { name }).filter({ visible: true }).click()
	await page.getByRole('dialog').last().waitFor()
}

async function importBoard(page: Page): Promise<string> {
	const { email } = await signupFreshUser(page)
	await waitForHydration(page)
	await page.getByLabel('Start from a Pivotal Tracker export').setInputFiles({
		name: 'readable.json',
		mimeType: 'application/json',
		buffer: Buffer.from(JSON.stringify(contrastBoard(email))),
	})
	await page.getByRole('button', { name: /^Import \d+ stories/ }).click()
	await page.waitForURL(PROJECT_URL, { timeout: 30_000 })
	return new URL(page.url()).pathname
}

for (const { name: size, ...viewport } of SIZES) {
	test.describe(`Text is easy to read, ${size}`, () => {
		test.use({ viewport, actionTimeout: 15_000 })
		test.setTimeout(240_000)

		test('pages anyone can open', async ({ page }) => {
			const faint: string[] = []
			for (const path of [
				'/',
				'/login',
				'/signup',
				'/forgot-password',
				'/blog',
				'/blog/pivotal-tracker-alternatives',
				'/changelog',
				'/privacy',
			]) {
				await open(page, path)
				await check(page, `${size} ${path}`, faint)
			}
			expect(faint, faint.join('\n')).toEqual([])
		})

		test('the board and everything on it', async ({ page, browser }) => {
			const faint: string[] = []
			const board = await importBoard(page)

			await open(page, board)
			await page.getByRole('button', { name: /^Show \d+ accepted/ }).click()
			await check(page, `${size} board`, faint)
			await open(page, board)
			await page.getByRole('checkbox', { name: 'Select story' }).first().check()
			await page.getByRole('checkbox', { name: 'Select story' }).nth(1).check()
			await check(page, `${size} board, stories selected`, faint)

			await open(page, `${board}?story=1`)
			await page.getByText('Another', { exact: true }).waitFor()
			await page.getByRole('textbox', { name: 'New comment' }).fill('Typed, so its button is on')
			await check(page, `${size} open story`, faint)
			await open(page, `${board}?story=1`)
			await page.getByRole('button', { name: /^History/ }).click()
			await page.getByText('imported', { exact: false }).last().waitFor()
			await check(page, `${size} history`, faint)
			await open(page, `${board}?story=1`)
			await page.getByRole('button', { name: 'Add label', exact: true }).click()
			await page.getByRole('combobox', { name: 'Add label' }).waitFor()
			await check(page, `${size} label picker`, faint)
			await open(page, `${board}?story=1`)
			await page.getByRole('button', { name: 'Add owner' }).click()
			await page.getByRole('listbox').waitFor()
			await check(page, `${size} people picker`, faint)
			await open(page, `${board}?story=5`)
			await page.getByRole('button', { name: 'Mark blocked' }).click()
			const blockedBy = page.getByRole('combobox', { name: 'Blocked by' })
			await blockedBy.waitFor()
			await check(page, `${size} blocker picker`, faint)
			await blockedBy.fill('Something else')
			await page.getByRole('option', { name: /^Add note/ }).waitFor()
			await check(page, `${size} blocker picker, a note typed`, faint)
			await open(page, `${board}?story=1`)
			await page.getByRole('button', { name: 'Add blocker' }).click()
			await blockedBy.waitFor()
			await check(page, `${size} blocker picker, some picked`, faint)
			await open(page, `${board}?story=3`)
			await page.getByText('Unblocked', { exact: true }).waitFor()
			await check(page, `${size} open story, no longer blocked`, faint)
			await open(page, `${board}?story=2`)
			await page.getByRole('list', { name: 'Blocks' }).waitFor()
			await check(page, `${size} open story that blocks another`, faint)
			await open(page, board)
			// What blocks a card shows beside its mark only with the focus, which measuring turns into this class
			await page
				.getByRole('button', { name: 'Story: Everything on one card' })
				.evaluate(card => card.classList.add('force-focus'))
			// Focus marks are left to the board above, as this card's no longer changes
			const focused = (await measureContrast(page)).filter(i => i.kind !== 'focus')
			expect(focused.map(i => i.what).join('\n')).toContain('text-red-200')
			faint.push(...describeFaint(tooFaint(focused)).map(line => `${size} blocked card with the focus: ${line}`))
			await open(page, `${board}?story=11`)
			await check(page, `${size} open accepted story`, faint)
			await open(page, `${board}?story=8`)
			await check(page, `${size} open release`, faint)

			await open(page, `${board}?q=story`)
			await page.getByText('A delivered story').filter({ visible: true }).first().waitFor()
			await check(page, `${size} search results`, faint)
			for (const [view, what] of [
				['done', 'Done'],
				['epics', 'Epics'],
				['mine', 'My work'],
				['icebox', 'Icebox'],
			]) {
				await open(page, `${board}?view=${view}`)
				if (view === 'epics') {
					await page
						.getByRole('button', { name: /^Open label/ })
						.first()
						.click()
					await page.getByText('What this epic is for').waitFor()
				}
				await check(page, `${size} ${what}`, faint)
			}

			for (const [path, what] of [
				['/tracker?list', 'projects'],
				['/tracker/new', 'new project'],
				[`${board}/settings`, 'Settings'],
				[`${board}/members`, 'Members'],
				['/profile', 'Profile'],
			]) {
				await open(page, path)
				await check(page, `${size} ${what}`, faint)
			}
			await open(page, '/tracker/new')
			await page.getByRole('button', { name: /Start from scratch/ }).click()
			await page.getByRole('button', { name: 'Advanced settings' }).click()
			await page.getByLabel(/^Iteration length/).waitFor()
			await check(page, `${size} new project form`, faint)

			await test.step('forms, dialogs and messages', async () => {
				await open(page, board)
				await page.getByRole('button', { name: 'Reject story' }).click()
				await page.getByRole('checkbox', { name: 'Select story' }).first().check()
				await page.getByRole('button', { name: 'Copy for LLM' }).click()
				await page.getByText('Copied to clipboard', { exact: true }).waitFor()
				await check(page, `${size} reject form and message`, faint)

				await open(page, board)
				await page.route('**/tracker/**', route => (route.request().method() === 'POST' ? route.abort() : route.continue()))
				await page.getByRole('button', { name: 'Finish story' }).click()
				await page.locator('li[data-state="open"]').filter({ hasText: 'Error' }).waitFor()
				await check(page, `${size} error message`, faint)
				await page.unroute('**/tracker/**')

				await open(page, board)
				await page.getByRole('button', { name: 'Add story to Current' }).click()
				await page.getByRole('dialog').waitFor()
				await check(page, `${size} new story dialog`, faint)
				await openFromMenu(page, board, /^Velocity$/)
				await page.getByRole('dialog').getByText('In progress', { exact: true }).waitFor()
				await check(page, `${size} velocity`, faint)
			})

			await test.step('as a visitor', async () => {
				await openFromMenu(page, board, /^Sharing/)
				await page.getByRole('switch').click()
				await expect(page.getByRole('switch')).toHaveAttribute('aria-checked', 'true')
				await page.getByRole('textbox', { name: 'Public link' }).waitFor()
				await check(page, `${size} share dialog`, faint)
				const context = await browser.newContext({ viewport })
				const visitor = await context.newPage()
				await open(visitor, new URL(board, page.url()).href)
				await check(visitor, `${size} public board`, faint)
				await open(visitor, new URL(`${board}?story=1`, page.url()).href)
				await visitor.getByText('Another', { exact: true }).waitFor()
				await check(visitor, `${size} public story`, faint)
				await context.close()
			})
			expect(faint, faint.join('\n')).toEqual([])
		})
	})
}
