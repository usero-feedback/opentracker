import { test, expect, type Browser, type Page } from '@playwright/test'
import {
	boardActionSaved,
	createProject,
	generateTestEmail,
	signupFreshUser,
	TEST_USER_PASSWORD,
	useFreshClientIp,
	waitForHydration,
} from '../utils/fixtures'

async function addStory(page: Page, title: string, column: 'Current' | 'Icebox', points?: string) {
	await page.locator(`[aria-label="Add story to ${column}"]:visible`).first().click()
	const dialog = page.getByRole('dialog', { name: 'Add Story' })
	await dialog.locator('#title').fill(title)
	if (points) {
		await dialog.getByRole('combobox').nth(1).click()
		await page.getByRole('option', { name: points, exact: true }).click()
	}
	const created = boardActionSaved(page, 'create')
	await dialog.getByRole('button', { name: `Add to ${column}` }).click()
	await created
	await expect(page.getByRole('button', { name: `Story: ${title}` })).toBeVisible()
}

// "14 Dec - Current" then "21 Dec", in board order
const iterationHeaders = (page: Page) => page.locator('button').filter({ hasText: /^\d{1,2} \w+( - Current)?Pts:/ })

// Formatted by the browser the board runs in, so month names match
const boardDate = (page: Page, daysFromToday: number) =>
	page.evaluate(days => {
		const date = new Date(Date.now() + days * 24 * 60 * 60 * 1000)
		return date.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' })
	}, daysFromToday)

async function openSettings(page: Page, projectId: string) {
	await page.getByRole('link', { name: 'Settings' }).first().click()
	await page.waitForURL(`/tracker/${projectId}/settings`)
	await waitForHydration(page)
}

// Signs up in a second browser through an invite link and lands on the board
async function joinAsMember(
	browser: Browser,
	link: string,
	projectName: string,
): Promise<{ page: Page; close: () => Promise<void> }> {
	const context = await browser.newContext({ baseURL: test.info().project.use.baseURL })
	const page = await context.newPage()
	await useFreshClientIp(page)
	await page.goto(link)
	await page.waitForURL(/\/signup\?/)
	await waitForHydration(page)
	await page.getByPlaceholder('Password').fill(TEST_USER_PASSWORD)
	await page.getByRole('button', { name: 'Create Account' }).click()
	await page.waitForURL(/\/invite\//, { timeout: 15000 })
	await waitForHydration(page)
	await page.getByRole('button', { name: `Join ${projectName}` }).click()
	await page.waitForURL(/\/tracker\/[a-z0-9]{10,}$/, { timeout: 15000 })
	await waitForHydration(page)
	return { page, close: () => context.close() }
}

test.describe('Project settings', () => {
	test('an owner changes the iteration length and point scale, and an open board re-plans on its own', async ({ page }) => {
		test.setTimeout(90_000)
		await signupFreshUser(page)
		const projectId = await createProject(page, 'Planner')
		await waitForHydration(page)
		await addStory(page, 'First big one', 'Current', '8')
		await addStory(page, 'Second big one', 'Current', '8')
		await addStory(page, 'Not estimated', 'Icebox')
		// Velocity 10, so the second 8 waits for next week
		await expect(iterationHeaders(page)).toHaveCount(2)
		await expect(iterationHeaders(page).nth(1)).toContainText(await boardDate(page, 7))

		// A second board stays open while the settings change
		const watcher = await page.context().newPage()
		await watcher.goto(`/tracker/${projectId}`)
		await waitForHydration(watcher)
		await expect(iterationHeaders(watcher).nth(1)).toContainText(await boardDate(page, 7))

		await openSettings(page, projectId)
		await page.getByRole('radio', { name: '2w' }).check({ force: true })
		await page.getByRole('radio', { name: /Fibonacci/ }).check({ force: true })
		await page.getByRole('button', { name: 'Save changes' }).click()
		await expect(page.getByText('Saved', { exact: true })).toBeVisible()
		await expect(page.getByRole('button', { name: 'Save changes' })).toBeDisabled()

		const inTwoWeeks = await boardDate(page, 14)
		await expect(iterationHeaders(watcher).nth(1)).toContainText(inTwoWeeks, { timeout: 15_000 })
		await expect(iterationHeaders(watcher).first()).toContainText('Current')
		await watcher.close()

		// The board offers the new scale
		await page.goto(`/tracker/${projectId}`)
		await waitForHydration(page)
		await expect(iterationHeaders(page).nth(1)).toContainText(inTwoWeeks)
		const estimate = page
			.getByRole('button', { name: 'Story: Not estimated' })
			.locator('..')
			.getByRole('group', { name: 'Estimate' })
		await expect(estimate.getByRole('button')).toHaveText(['0', '1', '2', '3', '5', '8'])
		const saved = boardActionSaved(page, 'update')
		await estimate.getByRole('button', { name: 'Estimate 5 points' }).click()
		await saved
		await expect(estimate).toHaveCount(0)
	})

	test('a member gets no settings link and no settings page', async ({ page, browser }) => {
		test.setTimeout(90_000)
		await signupFreshUser(page)
		const projectId = await createProject(page, 'Owners only')
		await waitForHydration(page)
		await page.goto(`/tracker/${projectId}/members`)
		await waitForHydration(page)
		const email = generateTestEmail()
		await page.locator('#invite-email').fill(email)
		await page.getByRole('button', { name: 'Invite', exact: true }).click()
		const link = await page.getByRole('textbox', { name: `Invite link for ${email}` }).inputValue()

		const member = await joinAsMember(browser, link, 'Owners only')
		try {
			await expect(member.page.getByRole('link', { name: /^Members/ }).first()).toBeVisible()
			await expect(member.page.getByRole('link', { name: 'Settings' })).toHaveCount(0)
			const response = await member.page.goto(`/tracker/${projectId}/settings`)
			expect(response?.status()).toBe(404)
			await expect(member.page.getByRole('heading', { name: 'Page not found' })).toBeVisible()
		} finally {
			await member.close()
		}
	})

	test('deleting a project needs its name typed, then removes it', async ({ page }) => {
		await signupFreshUser(page)
		const projectId = await createProject(page, 'Short lived')
		await waitForHydration(page)
		await openSettings(page, projectId)

		const confirm = page.getByLabel(/^Type Short lived to delete it/)
		const button = page.getByRole('button', { name: 'Delete project' })
		await expect(button).toBeDisabled()
		await confirm.fill('short lived')
		await expect(button).toBeDisabled()
		await confirm.fill('Short lived')
		await expect(button).toBeEnabled()
		await confirm.press('Enter')

		await page.waitForURL(/\/tracker(\?list|\/new)/, { timeout: 15_000 })
		const response = await page.goto(`/tracker/${projectId}`)
		expect(response?.status()).toBe(404)
	})
})
