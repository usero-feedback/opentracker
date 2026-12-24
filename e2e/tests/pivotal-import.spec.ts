import path from 'node:path'
import { expect, test, type Locator, type Page } from '@playwright/test'
import { boardActionSaved, ON_TITLE, PROJECT_URL, signupFreshUser, waitForHydration } from '../utils/fixtures'

const EXPORT = path.resolve('e2e/fixtures/acme_web_20250320_0915.csv')

const story = (page: Page, title: string): Locator => page.getByRole('button', { name: `Story: ${title}` })

test.describe('Pivotal Tracker import', () => {
	test.beforeEach(async ({ page }) => {
		await signupFreshUser(page)
		await waitForHydration(page)
	})

	test('imports an export onto a new board', async ({ page }) => {
		// Import is a first choice, side by side with starting from scratch
		await expect(page.getByText('Start from a Pivotal Tracker export')).toBeVisible()
		await expect(page.getByRole('button', { name: /Start from scratch/ })).toBeVisible()
		await page.getByLabel('Start from a Pivotal Tracker export').setInputFiles(EXPORT)
		await expect(page.getByText('16 stories, 1 epic, 11 labels, 10 comments')).toBeVisible()
		await expect(page.getByLabel('Project name')).toHaveValue('acme web')

		await page.getByRole('button', { name: 'Import 16 stories' }).click()
		await page.waitForURL(PROJECT_URL, { timeout: 30_000 })
		await waitForHydration(page)

		await expect(page.getByRole('status').filter({ hasText: 'Imported' })).toHaveText(
			'Imported 16 stories, 1 epic, 11 labels, 10 comments.',
		)
		await expect(page.getByRole('button', { name: /^Epics/ })).toHaveText(/Epics\s*1/)
		await expect(page.getByRole('button', { name: /^Icebox/ })).toHaveText(/Icebox\s*3/)

		// A started story sits in Current with its label and Pivotal's estimate: the board took the export's Fibonacci scale
		const invoice = story(page, 'Invoice PDF export')
		await expect(invoice).toBeVisible()
		await expect(invoice.getByText('3', { exact: true }).first()).toBeVisible()
		await expect(invoice.getByRole('button', { name: 'Finish story' })).toBeVisible()
		await expect(invoice).toContainText('billing')

		// Comments keep the Pivotal author and date
		const slack = story(page, 'Slack notifications')
		await slack.getByText('Slack notifications', { exact: true }).click()
		await expect(slack.getByText('Lots of asks for this.')).toBeVisible()
		await expect(slack.getByText('14 Jan 2025', { exact: false })).toBeVisible()

		const done = page.getByRole('button', { name: /^Done/ })
		await expect(done).toHaveText(/Done\s*5/)
		await done.click()
		await expect(story(page, 'Sign up with Google')).toBeVisible()
	})

	test('a story added to an Icebox longer than the list shows past the Show more cut', async ({ page }) => {
		const rows = Array.from({ length: 205 }, (_, i) => `${i + 1},Imported ${i + 1},feature,unscheduled`)
		await page.getByLabel('Start from a Pivotal Tracker export').setInputFiles({
			name: 'long_icebox.csv',
			mimeType: 'text/csv',
			buffer: Buffer.from(['Id,Title,Type,Current State', ...rows].join('\n')),
		})
		await page.getByRole('button', { name: 'Import 205 stories' }).click()
		await page.waitForURL(PROJECT_URL, { timeout: 30_000 })
		await waitForHydration(page)
		await expect(page.getByRole('button', { name: 'Show 5 more' })).toBeVisible()

		await page.locator('[aria-label="Add story to Icebox"]:visible').first().click()
		const dialog = page.getByRole('dialog', { name: 'Add Story' })
		await dialog.locator('#title').fill('Just added')
		const saved = boardActionSaved(page, 'create')
		await dialog.getByRole('button', { name: 'Add to Icebox' }).click()
		await saved
		await expect(page.getByRole('button', { name: 'Show 5 more' })).toBeVisible()
		// A card opens only once the server has numbered it
		await expect(page.locator('[data-story-number="206"]')).toContainText('Just added')
		// Opening it shows its details without unfolding the rest
		await story(page, 'Just added').click(ON_TITLE)
		await expect(story(page, 'Just added').getByLabel('Story title')).toHaveValue('Just added')
		await expect(page.getByRole('button', { name: 'Show 5 more' })).toBeVisible()

		await page.getByRole('button', { name: 'Show 5 more' }).click()
		await expect(page.locator('[data-column="icebox-column"] [aria-label^="Story: "]')).toHaveCount(206)
	})

	test('stories added from the add rows show past the cut in both columns', async ({ page }) => {
		// Velocity 10 and 5 points each: two stories fill this iteration, so 203 wait in the backlog
		const rows = (state: string, from: number) =>
			Array.from({ length: 205 }, (_, i) => `${from + i},${state} ${i + 1},feature,5,${state}`)
		await page.getByLabel('Start from a Pivotal Tracker export').setInputFiles({
			name: 'long_board.csv',
			mimeType: 'text/csv',
			buffer: Buffer.from(
				['Id,Title,Type,Estimate,Current State', ...rows('unstarted', 1), ...rows('unscheduled', 1001)].join('\n'),
			),
		})
		await page.getByRole('button', { name: 'Import 410 stories' }).click()
		await page.waitForURL(PROJECT_URL, { timeout: 30_000 })
		await waitForHydration(page)

		for (const [id, label] of [
			['current-column', 'Add a story to Current'],
			['icebox-column', 'Add a story to the Icebox'],
		]) {
			const column = page.locator(`[data-column="${id}"]`)
			const more = column.getByRole('button', { name: /^Show \d+ more/ })
			const hidden = await more.textContent()
			const input = page.getByRole('textbox', { name: label })
			for (const title of [`First in ${id}`, `Second in ${id}`]) {
				await input.fill(title)
				await input.press('Enter')
				await expect(column.getByRole('button', { name: `Story: ${title}` })).toBeInViewport()
			}
			// The rest stay folded, so a long column never renders whole
			await expect(more).toHaveText(hidden ?? '')
		}
	})

	test('explains a file that is not a Pivotal export', async ({ page }) => {
		await page.getByLabel('Start from a Pivotal Tracker export').setInputFiles({
			name: 'notes.csv',
			mimeType: 'text/csv',
			buffer: Buffer.from('Name,Status\nWrite the post,done\n'),
		})
		await expect(page.getByRole('alert')).toHaveText(/doesn't look like a Pivotal Tracker export/)
		await expect(page.getByRole('button', { name: 'Import', exact: true })).toBeDisabled()

		// Back to the two first choices
		await page.getByRole('button', { name: 'Remove file' }).click()
		await expect(page.getByRole('button', { name: /Start from scratch/ })).toBeVisible()
		await expect(page.getByLabel('Start from a Pivotal Tracker export')).toBeAttached()
	})
})
