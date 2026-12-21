import { expect, test, type Page } from '@playwright/test'
import { clipboardText, PROJECT_URL, signupFreshUser, useFreshClientIp, waitForHydration } from '../utils/fixtures'

const link = (id: number) => `https://www.pivotaltracker.com/story/show/${id}`

// The invoice names a story accepted long before the new project's first iteration, which the board doesn't load
const CSV = [
	'Id,Title,Type,Current State,Created at,Accepted at,Description,URL,Comment',
	`187000101,Take card payments,feature,accepted,"Feb 3, 2025","Feb 10, 2025",Stripe first.,${link(187000101)},`,
	`187000102,Send invoices,feature,started,"Mar 3, 2025",,Builds on ${link(187000101)} and ${link(99)}.,${link(187000102)},"Same bug as https://www.pivotaltracker.com/n/projects/2345678/stories/187000103 (Ana Lopez - Mar 4, 2025)"`,
	`187000103,Fix rounding,bug,unscheduled,"Mar 5, 2025",,Run \`open ${link(187000101)}\`,${link(187000103)},`,
].join('\n')

const story = (page: Page, title: string) => page.getByRole('button', { name: `Story: ${title}` })

async function pick(page: Page): Promise<void> {
	await page.getByLabel('Start from a Pivotal Tracker export').setInputFiles({
		name: 'acme_web.csv',
		mimeType: 'text/csv',
		buffer: Buffer.from(CSV),
	})
}

async function runImport(page: Page): Promise<string> {
	await page.getByRole('button', { name: 'Import 3 stories' }).click()
	await page.waitForURL(PROJECT_URL, { timeout: 30_000 })
	await waitForHydration(page)
	return new URL(page.url()).pathname
}

// The same for an id nobody has and for a story in someone else's project
async function expectNotFound(page: Page): Promise<void> {
	await expect(page.getByRole('main')).toHaveText(
		'404Story not foundNone of your projects has a story with this Pivotal id.Your projects',
	)
}

test.describe('Old Pivotal ids', () => {
	test('links between imported stories work, and an old id finds its story by search and by address', async ({ page }) => {
		await signupFreshUser(page)
		await waitForHydration(page)
		await pick(page)
		await expect(page.getByRole('checkbox', { name: 'Point 2 old Pivotal links at the new stories' })).toBeChecked()
		const board = await runImport(page)

		// Follow the rewritten link to the accepted story
		const invoices = story(page, 'Send invoices')
		await invoices.getByText('Send invoices', { exact: true }).click()
		await invoices.getByRole('button', { name: 'Copy Pivotal id 187000102' }).click()
		expect(await clipboardText(page)).toBe('187000102')
		const origin = new URL(page.url()).origin
		await expect(invoices.locator(`a[href="${link(99)}"]`)).toBeVisible()
		// Comments show a bare URL as text
		await expect(invoices.getByText(`Same bug as ${origin}${board}?story=3`)).toBeVisible()
		await invoices.locator(`a[href="${origin}${board}?story=1"]`).click()
		await expect(page).toHaveURL(/story=1/)
		await waitForHydration(page)
		const payments = story(page, 'Take card payments')
		await expect(payments.getByLabel('Story title')).toHaveValue('Take card payments')
		await expect(payments).toBeInViewport()

		// Search from the board, which has not loaded that story
		await page.goto(board)
		await waitForHydration(page)
		await expect(payments).toHaveCount(0)
		await page.getByRole('textbox', { name: 'Search icebox' }).fill('#187000101')
		const found = page.getByRole('list', { name: 'Found by id' }).getByRole('button')
		await expect(found).toHaveCount(1)
		await expect(found).toContainText('Take card payments')
		await expect(found).toContainText('Was Pivotal 187000101, now in Done')
		await found.click()
		await expect(page).toHaveURL(/view=done/)
		await expect(payments.getByLabel('Story title')).toHaveValue('Take card payments')
		await expect(payments).toBeInViewport()

		// One already in the column shows as its card alone
		await page.goto(board)
		await waitForHydration(page)
		await page.getByRole('textbox', { name: 'Search icebox' }).fill('187000103')
		await expect(story(page, 'Fix rounding')).toBeVisible()
		await expect(page.getByRole('list', { name: 'Found by id' })).toHaveCount(0)

		await page.goto('/pivotal/187000101')
		await expect(page).toHaveURL(`${board}?view=done&story=1`)
		await expect(payments.getByLabel('Story title')).toHaveValue('Take card payments')
		await page.goto('/pivotal/99')
		await expectNotFound(page)
	})

	test('signed out, an old address leads through login to the story; someone else sees what a wrong id shows', async ({
		page,
	}) => {
		const { email, password } = await signupFreshUser(page)
		await waitForHydration(page)
		await pick(page)
		await page.getByRole('checkbox', { name: 'Point 2 old Pivotal links at the new stories' }).uncheck()
		const board = await runImport(page)
		const invoices = story(page, 'Send invoices')
		await invoices.getByText('Send invoices', { exact: true }).click()
		await expect(invoices.locator(`a[href="${link(187000101)}"]`)).toBeVisible()

		await page.context().clearCookies()
		await signupFreshUser(page)
		await page.goto('/pivotal/187000101')
		await expectNotFound(page)

		await page.context().clearCookies()
		await useFreshClientIp(page)
		await page.goto('/pivotal/187000101')
		await expect(page).toHaveURL(/\/login\?redirectTo=/)
		await waitForHydration(page)
		await page.getByPlaceholder('Email').fill(email)
		await page.getByPlaceholder('Password').fill(password)
		await page.getByRole('button', { name: 'Log In' }).click()
		await expect(page).toHaveURL(new RegExp(`${board}\\?.*story=1`))
		await expect(story(page, 'Take card payments').getByLabel('Story title')).toHaveValue('Take card payments')
	})
})
