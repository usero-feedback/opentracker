import path from 'node:path'
import { expect, test, type Locator, type Page } from '@playwright/test'
import { PROJECT_URL, signupFreshUser, waitForHydration } from '../utils/fixtures'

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
