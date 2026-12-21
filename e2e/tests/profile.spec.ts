import { test, expect, type Page } from '@playwright/test'
import { generateTestEmail, login, signupFreshUser, waitForHydration } from '../utils/fixtures'

async function openProfile(page: Page) {
	await page.goto('/profile')
	await waitForHydration(page)
}

const save = (page: Page) => page.getByRole('button', { name: 'Update Profile' }).click()

test('changing only the email asks for the current password and keeps it', async ({ page }) => {
	const { password } = await signupFreshUser(page)
	const email = generateTestEmail()
	await openProfile(page)
	await page.getByLabel('Email Address').fill(email)
	await save(page)
	await expect(page.getByText('Current password is required')).toBeVisible()

	await page.getByLabel('Current Password').fill(password)
	await page.getByLabel('Current Password').press('Enter')
	await page.waitForURL('/profile?updated=true')
	await expect(page.getByText('Profile updated successfully!')).toBeVisible()
	await expect(page.getByLabel('Email Address')).toHaveValue(email)
	await expect(page.getByLabel('Current Password')).toHaveValue('')

	await page.context().clearCookies()
	await login(page, email, password)
})

test('changing only the password needs the current one, refuses a short one and logs out other browsers', async ({
	page,
	browser,
}) => {
	const { email, password } = await signupFreshUser(page)
	const context = await browser.newContext({ baseURL: test.info().project.use.baseURL })
	const other = await context.newPage()
	await login(other, email, password)

	await openProfile(page)
	await page.getByLabel('Current Password').fill(password)
	await page.getByLabel('New Password').fill('short')
	await save(page)
	await expect(page.getByText('Password is too short')).toBeVisible()

	await page.getByLabel('New Password').fill('AnotherPassword1!')
	await save(page)
	await page.waitForURL('/profile?updated=password')
	await expect(page.getByText('Password saved, and your other browsers are logged out.')).toBeVisible()
	await expect(page.getByLabel('New Password')).toHaveValue('')
	await other.goto('/profile')
	await expect(other).toHaveURL(/\/login/)
	await context.close()

	await page.context().clearCookies()
	await login(page, email, 'AnotherPassword1!')
})
