import { test, expect, type Browser, type Page } from '@playwright/test'
import {
	boardActionSaved,
	createApiKey,
	createProject,
	generateTestEmail,
	mcp,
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

const nameField = (page: Page) => page.getByLabel('Name', { exact: true })
const saveButton = (page: Page) => page.getByRole('button', { name: /^Sav(e changes|ing)/ })

async function reopenSettings(page: Page, projectId: string) {
	await page.goto(`/tracker/${projectId}/settings`)
	await waitForHydration(page)
}

// Keeps the next settings save from reaching the server until released
async function holdSave(page: Page) {
	const gate = Promise.withResolvers<void>()
	const isSave = (url: URL) => url.pathname.endsWith('/settings.data')
	await page.route(isSave, async route => {
		if (route.request().method() === 'POST') await gate.promise
		await route.continue()
	})
	return { release: gate.resolve }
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
			expect(response?.status()).toBe(403)
			await expect(member.page.getByRole('heading', { name: 'Only owners can change settings' })).toBeVisible()
			await expect(member.page.getByText(/doesn't exist/)).toHaveCount(0)
			// The app's own page, wordmark and all
			await expect(member.page.locator('body')).toHaveCSS('background-image', 'none')
			await expect(member.page.getByRole('banner')).toBeVisible()
			await member.page.getByRole('link', { name: 'Back to the board' }).click()
			await expect(member.page).toHaveURL(new RegExp(`/tracker/${projectId}$`))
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

	test('edits stay when a story is filed and a webhook added meanwhile', async ({ page }) => {
		await signupFreshUser(page)
		const projectId = await createProject(page, 'Busy board')
		const key = await createApiKey(page)
		await reopenSettings(page, projectId)
		await nameField(page).fill('Busier board')
		await page.getByRole('radio', { name: '2w' }).check({ force: true })

		await mcp(page, key, 'create_story', { projectId, title: 'Filed by an agent' })
		await page.getByLabel('Webhook URL').fill('https://example.com/hook')
		await page.keyboard.press('Enter')
		await expect(page.getByRole('listitem', { name: 'https://example.com/hook' })).toBeVisible()

		await expect(nameField(page)).toHaveValue('Busier board')
		await expect(page.getByRole('radio', { name: '2w' })).toBeChecked()
		await nameField(page).press('Enter')
		await expect(page.getByText('Saved', { exact: true })).toBeVisible()
		await reopenSettings(page, projectId)
		await expect(nameField(page)).toHaveValue('Busier board')
		await expect(page.getByRole('radio', { name: '2w' })).toBeChecked()
	})

	test('what is typed while a save runs stays, also when it undoes that save', async ({ page }) => {
		await signupFreshUser(page)
		const projectId = await createProject(page, 'First')
		await reopenSettings(page, projectId)
		const save = await holdSave(page)
		await nameField(page).fill('Second')
		await page.getByRole('radio', { name: '2w' }).check({ force: true })
		await nameField(page).press('Enter')
		await expect(saveButton(page)).toHaveText('Saving...')
		await nameField(page).fill('First')
		await page.getByRole('radio', { name: '3w' }).check({ force: true })
		save.release()

		await expect(saveButton(page)).toHaveText('Save changes')
		await expect(page.getByRole('link', { name: 'Second' })).toBeVisible()
		await expect(nameField(page)).toHaveValue('First')
		await expect(page.getByRole('radio', { name: '3w' })).toBeChecked()
		await saveButton(page).click()
		await expect(page.getByText('Saved', { exact: true })).toBeVisible()
		await reopenSettings(page, projectId)
		await expect(nameField(page)).toHaveValue('First')
		await expect(page.getByRole('radio', { name: '3w' })).toBeChecked()
	})

	test('leaving with unsaved changes asks first, and never after a save', async ({ page }) => {
		await signupFreshUser(page)
		const projectId = await createProject(page, 'Stay here')
		await waitForHydration(page)
		await openSettings(page, projectId)
		const asked: string[] = []
		let answer: 'accept' | 'dismiss' = 'dismiss'
		page.on('dialog', dialog => {
			asked.push(dialog.type())
			void dialog[answer]()
		})
		const back = page.getByRole('link', { name: 'Stay here' })

		await nameField(page).fill('Changed')
		await back.click()
		await expect.poll(() => asked).toEqual(['confirm'])
		await page.goBack()
		await expect.poll(() => asked).toEqual(['confirm', 'confirm'])
		await page.evaluate(() => void setTimeout(() => location.reload()))
		await expect.poll(() => asked).toEqual(['confirm', 'confirm', 'beforeunload'])
		await expect(page).toHaveURL(/\/settings$/)
		await expect(nameField(page)).toHaveValue('Changed')

		// Leaving during a save waits for it instead of asking
		const save = await holdSave(page)
		await saveButton(page).click()
		await back.click()
		await expect(page).toHaveURL(/\/settings$/)
		save.release()
		await page.waitForURL(new RegExp(`/tracker/${projectId}$`))
		expect(asked).toHaveLength(3)

		await openSettings(page, projectId)
		await expect(nameField(page)).toHaveValue('Changed')
		await nameField(page).fill('Thrown away')
		answer = 'accept'
		await page.getByRole('link', { name: 'Changed' }).click()
		await page.waitForURL(new RegExp(`/tracker/${projectId}$`))
		expect(asked).toHaveLength(4)
	})

	test('leaving during a save that never answers asks after a few seconds', async ({ page }) => {
		await signupFreshUser(page)
		const projectId = await createProject(page, 'Hanging')
		await reopenSettings(page, projectId)
		await holdSave(page)
		await nameField(page).fill('Never saved')
		await nameField(page).press('Enter')
		await expect(saveButton(page)).toHaveText('Saving...')
		const asked = page.waitForEvent('dialog')
		await page.getByRole('link', { name: 'Hanging' }).click()
		const dialog = await asked
		expect(dialog.message()).toBe('Still saving. Leave anyway?')
		await dialog.accept()
		await page.waitForURL(new RegExp(`/tracker/${projectId}$`))
	})

	test('someone who is no longer an owner is told so when they save', async ({ page, browser }) => {
		test.setTimeout(90_000)
		await signupFreshUser(page)
		const projectId = await createProject(page, 'Two owners')
		await page.goto(`/tracker/${projectId}/members`)
		await waitForHydration(page)
		const email = generateTestEmail()
		await page.locator('#invite-email').fill(email)
		await page.locator('#invite-role').selectOption('owner')
		await page.getByRole('button', { name: 'Invite', exact: true }).click()
		const link = await page.getByRole('textbox', { name: `Invite link for ${email}` }).inputValue()
		const second = await joinAsMember(browser, link, 'Two owners')
		try {
			await reopenSettings(second.page, projectId)
			await nameField(second.page).fill('Mine now')
			await page.reload()
			await waitForHydration(page)
			const role = page.getByRole('combobox', { name: `Role for ${email.slice(0, email.indexOf('@'))}` })
			const changed = page.waitForResponse(r => r.request().method() === 'POST')
			await role.selectOption('member')
			await changed

			await nameField(second.page).press('Enter')
			await expect(second.page.getByRole('alert')).toHaveText('Not saved. Only owners can change settings.')
			await expect(nameField(second.page)).toHaveValue('Mine now')
		} finally {
			await second.close()
		}
	})

	test("a save never overwrites another owner's change without asking", async ({ page }) => {
		await signupFreshUser(page)
		const projectId = await createProject(page, 'Original')
		await reopenSettings(page, projectId)
		await nameField(page).fill('Mine')

		const other = await page.context().newPage()
		await reopenSettings(other, projectId)
		await nameField(other).fill('Theirs')
		await other.getByRole('radio', { name: '2w' }).check({ force: true })
		await nameField(other).press('Enter')
		await expect(other.getByText('Saved', { exact: true })).toBeVisible()

		await nameField(page).press('Enter')
		await expect(page.getByRole('alert')).toHaveText('Someone else changed the name to "Theirs". Save again to use yours.')
		await expect(page.getByRole('link', { name: 'Theirs' })).toBeVisible()
		await expect(nameField(page)).toHaveValue('Mine')
		await expect(page.getByRole('radio', { name: '2w' })).toBeChecked()

		await nameField(page).press('Enter')
		await expect(page.getByText('Saved', { exact: true })).toBeVisible()
		await reopenSettings(other, projectId)
		await expect(nameField(other)).toHaveValue('Mine')
		await expect(other.getByRole('radio', { name: '2w' })).toBeChecked()
	})

	test('a save that never reaches the server keeps the edits', async ({ page }) => {
		await signupFreshUser(page)
		const projectId = await createProject(page, 'Offline')
		await reopenSettings(page, projectId)
		await nameField(page).fill('Typed offline')
		await page.context().setOffline(true)
		await nameField(page).press('Enter')
		await expect(page.getByRole('alert')).toHaveText('Not saved. Try again.')
		await expect(nameField(page)).toHaveValue('Typed offline')
		await page.context().setOffline(false)
		await nameField(page).press('Enter')
		await expect(page.getByText('Saved', { exact: true })).toBeVisible()
	})

	test('edits stay when the connection drops before the router could look anything up', async ({ page }) => {
		await signupFreshUser(page)
		const projectId = await createProject(page, 'Dropped')
		// React Router's lookup of routes it doesn't know yet, which a page that has them all never makes
		await page.route('**/__manifest*', route => route.abort())
		await reopenSettings(page, projectId)
		await nameField(page).fill('Typed as it dropped')
		await page.context().setOffline(true)
		await nameField(page).press('Enter')
		await expect(page.getByRole('alert')).toHaveText('Not saved. Try again.')
		await expect(nameField(page)).toHaveValue('Typed as it dropped')
		await page.context().setOffline(false)
		await nameField(page).press('Enter')
		await expect(page.getByText('Saved', { exact: true })).toBeVisible()
	})
})
