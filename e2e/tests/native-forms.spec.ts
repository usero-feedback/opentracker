import { randomUUID } from 'node:crypto'
import { test, expect, type Page } from '@playwright/test'
import { GOOGLE_ON, startFakeGoogle } from '../utils/fakeGoogle'
import { fillAuthForm, generateTestEmail, TEST_USER_EMAIL, TEST_USER_PASSWORD, useFreshClientIp } from '../utils/fixtures'

// What the browser does by itself when someone submits before React has loaded
test.use({ javaScriptEnabled: false })

const NEW_PASSWORD = 'BrandNewPassword1!'
let urls: string[] = []

test.beforeEach(async ({ page }) => {
	urls = []
	page.on('request', request => urls.push(request.url()))
	await useFreshClientIp(page)
})
test.afterEach(() => {
	const leaks = urls.filter(url =>
		[TEST_USER_PASSWORD, NEW_PASSWORD, 'NotThePassword1'].some(p => decodeURIComponent(url).includes(p)),
	)
	expect(leaks, 'passwords in an address').toEqual([])
})

async function submit(page: Page, button: string) {
	await page.getByRole('button', { name: button }).click()
	await page.waitForLoadState()
}

async function signUp(page: Page): Promise<string> {
	const email = generateTestEmail()
	await page.goto('/signup')
	await fillAuthForm(page, email, TEST_USER_PASSWORD)
	await submit(page, 'Create Account')
	return email
}

test('login works, keeps where it was going, and says when the password is wrong', async ({ page }) => {
	await page.goto('/login?redirectTo=/profile')
	await fillAuthForm(page, TEST_USER_EMAIL, 'NotThePassword1!')
	await submit(page, 'Log In')
	await expect(page.getByText('Invalid email or password')).toBeVisible()
	await fillAuthForm(page, TEST_USER_EMAIL, TEST_USER_PASSWORD)
	await submit(page, 'Log In')
	await expect(page).toHaveURL('/profile')
})

test('signup works, and so does changing the email or password on the profile', async ({ page }) => {
	await signUp(page)
	await expect(page).toHaveURL('/tracker/new')

	await page.goto('/profile')
	const moved = generateTestEmail()
	await page.getByLabel('Email Address').fill(moved)
	await page.getByLabel('Current Password').fill(TEST_USER_PASSWORD)
	await submit(page, 'Update Profile')
	await expect(page).toHaveURL('/profile?updated=true')
	await expect(page.getByLabel('Email Address')).toHaveValue(moved)

	await page.getByLabel('New Password').fill(NEW_PASSWORD)
	await page.getByLabel('Current Password').fill(TEST_USER_PASSWORD)
	await submit(page, 'Update Profile')
	await expect(page).toHaveURL('/profile?updated=password')
	await page.context().clearCookies()
	await page.goto('/login')
	await fillAuthForm(page, moved, NEW_PASSWORD)
	await submit(page, 'Log In')
	await expect(page).toHaveURL('/tracker/new')
})

test('asking for a reset link works, and keeps the address out of the URL', async ({ page }) => {
	await page.goto('/forgot-password?redirectTo=/profile')
	await page.getByPlaceholder('Email').fill(generateTestEmail())
	await submit(page, 'Email me a link')
	await expect(page.getByRole('heading', { name: 'Check your email' })).toBeVisible()
	await expect(page.getByText('If that address has an account')).toBeVisible()
	await expect(page).toHaveURL('/forgot-password?redirectTo=/profile')
})

test('the reset page has no password field until React has checked the link', async ({ page }) => {
	await page.goto('/reset-password#made-up')
	await expect(page.getByRole('heading', { name: 'Set a new password' })).toBeVisible()
	await expect(page.locator('input')).toHaveCount(0)
})

test.describe('with Google', () => {
	test.skip(!GOOGLE_ON, 'needs the dev server pointed at the fake Google')
	let google: Awaited<ReturnType<typeof startFakeGoogle>>
	test.beforeAll(async () => {
		google = await startFakeGoogle()
	})
	test.afterAll(() => google.stop())

	const continueWithGoogle = async (page: Page, email: string) => {
		google.next({ sub: randomUUID(), email })
		await page.goto('/login')
		await page.getByRole('link', { name: 'Continue with Google' }).click()
	}

	test('connecting an account works, and says when the password is wrong', async ({ page }) => {
		const email = await signUp(page)
		await continueWithGoogle(page, email)
		await expect(page).toHaveURL('/auth/google/connect')
		await page.getByPlaceholder('Password').fill('NotThePassword1!')
		await submit(page, 'Connect Google')
		await expect(page.getByText('Incorrect password')).toBeVisible()
		await page.getByPlaceholder('Password').fill(TEST_USER_PASSWORD)
		await submit(page, 'Connect Google')
		await expect(page).toHaveURL('/tracker/new')
	})

	test('a Google-only account can set a password and change it', async ({ page }) => {
		await continueWithGoogle(page, generateTestEmail())
		await expect(page).toHaveURL('/tracker/new')
		await page.goto('/profile')
		await page.getByLabel('New Password').fill(TEST_USER_PASSWORD)
		await submit(page, 'Set Password')
		await expect(page).toHaveURL('/profile?updated=password')
		await page.goto('/profile')
		await page.getByLabel('New Password').fill(NEW_PASSWORD)
		await page.getByLabel('Current Password').fill(TEST_USER_PASSWORD)
		await submit(page, 'Change Password')
		await expect(page).toHaveURL('/profile?updated=password')
	})
})
