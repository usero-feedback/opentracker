import { test, expect, type Browser, type Locator, type Page } from '@playwright/test'
import {
	boardActionSaved,
	createProject,
	generateTestEmail,
	signupFreshUser,
	TEST_USER_PASSWORD,
	useFreshClientIp,
	waitForHydration,
} from '../utils/fixtures'

const story = (page: Page, title: string): Locator => page.getByRole('button', { name: `Story: ${title}` })

async function addToCurrent(page: Page, title: string) {
	await page.locator('[aria-label="Add story to Current"]:visible').first().click()
	const dialog = page.getByRole('dialog', { name: 'Add Story' })
	await dialog.locator('#title').fill(title)
	const created = boardActionSaved(page, 'create')
	await dialog.getByRole('button', { name: 'Add to Current' }).click()
	await created
	await expect(story(page, title)).toBeVisible()
}

async function invite(page: Page, email: string, role: 'member' | 'viewer'): Promise<string> {
	await page.locator('#invite-email').fill(email)
	await page.locator('#invite-role').selectOption(role)
	await page.getByRole('button', { name: 'Invite', exact: true }).click()
	const link = page.getByRole('textbox', { name: `Invite link for ${email}` })
	await expect(link).toHaveValue(/\/invite\/[A-Za-z0-9_-]+$/)
	await expect(page.getByText(`Send ${email} this link to join.`)).toBeVisible()
	return link.inputValue()
}

// A new person in their own browser: opens the invite link, signs up with the address it filled in, and lands on the board
async function acceptAsNewUser(browser: Browser, link: string, email: string, projectId: string) {
	const context = await browser.newContext({ baseURL: test.info().project.use.baseURL })
	const page = await context.newPage()
	await useFreshClientIp(page)
	await page.goto(link)
	await page.waitForURL(/\/signup\?/)
	await waitForHydration(page)
	await expect(page.getByText(/invited you to Team board/)).toBeVisible()
	await expect(page.getByPlaceholder('Email')).toHaveValue(email)
	await page.getByPlaceholder('Password').fill(TEST_USER_PASSWORD)
	await page.getByRole('button', { name: 'Create Account' }).click()
	// Back on the invite, which joins only on a click
	await page.waitForURL(/\/invite\//, { timeout: 15000 })
	await waitForHydration(page)
	await page.getByRole('button', { name: 'Join Team board' }).click()
	await page.waitForURL(new RegExp(`/tracker/${projectId}$`), { timeout: 15000 })
	await waitForHydration(page)
	return { page, close: () => context.close() }
}

test.describe('Team members', () => {
	test('an owner invites by link, a member works the board, a viewer only reads, and a removed member loses it', async ({
		page,
		browser,
	}) => {
		test.setTimeout(90_000)
		await signupFreshUser(page)
		const projectId = await createProject(page, 'Team board')
		await waitForHydration(page)
		await addToCurrent(page, 'Shared work')

		await page
			.getByRole('link', { name: /^Members/ })
			.first()
			.click()
		await page.waitForURL(`/tracker/${projectId}/members`)
		await waitForHydration(page)
		const memberEmail = generateTestEmail()
		const viewerEmail = generateTestEmail()
		const memberLink = await invite(page, memberEmail, 'member')
		const viewerLink = await invite(page, viewerEmail, 'viewer')

		const member = await acceptAsNewUser(browser, memberLink, memberEmail, projectId)
		const viewer = await acceptAsNewUser(browser, viewerLink, viewerEmail, projectId)
		try {
			// The member starts the story
			const card = story(member.page, 'Shared work')
			const estimate = card.getByRole('button', { name: 'Estimate 1 point' })
			const estimated = boardActionSaved(member.page, 'update')
			await estimate.click()
			await estimated
			const started = boardActionSaved(member.page, 'transition')
			await card.getByRole('button', { name: 'Start story' }).click()
			await started
			await expect(card.getByRole('button', { name: 'Finish story' })).toBeVisible()

			// The viewer sees it, started, with no way to change anything
			await viewer.page.reload()
			await waitForHydration(viewer.page)
			const seen = story(viewer.page, 'Shared work')
			await expect(seen).toBeVisible()
			await expect(viewer.page.getByText('View only').first()).toBeVisible()
			await expect(seen.getByRole('button', { name: /story$/ })).toHaveCount(0)
			await expect(viewer.page.getByRole('button', { name: 'Add Story' })).toHaveCount(0)
			await expect(viewer.page.getByRole('button', { name: /^Sharing/ })).toHaveCount(0)

			// The owner sees all three and removes the member
			await page.reload()
			await waitForHydration(page)
			const people = page.getByRole('region', { name: /^People/ })
			await expect(people.getByRole('listitem')).toHaveCount(3)
			const memberName = memberEmail.slice(0, memberEmail.indexOf('@'))
			const row = people.getByRole('listitem').filter({ hasText: memberEmail })
			await expect(row.getByRole('combobox', { name: `Role for ${memberName}` })).toHaveValue('member')
			await row.getByRole('button', { name: 'Remove', exact: true }).click()
			const removed = page.waitForResponse(r => r.request().method() === 'POST' && r.url().includes('/members'))
			await row.getByRole('button', { name: `Remove ${memberName}` }).click()
			await removed
			await expect(people.getByRole('listitem')).toHaveCount(2)

			const gone = await member.page.goto(`/tracker/${projectId}`)
			expect(gone?.status()).toBe(404)
			await member.page.goto('/tracker?list')
			await expect(member.page.getByText('Team board')).toHaveCount(0)
		} finally {
			await member.close()
			await viewer.close()
		}
	})
})
