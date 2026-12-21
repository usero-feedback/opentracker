import { test, expect, type Browser, type Page } from '@playwright/test'
import {
	createApiKey,
	createProject,
	fillAuthForm,
	generateTestEmail,
	login,
	signupFreshUser,
	useFreshClientIp,
	waitForHydration,
} from '../utils/fixtures'
import { newestResetLink, resetLinks } from '../utils/serverLog'

test.skip(process.env.PLAYWRIGHT_BASE_URL !== undefined, 'reads the links the dev server logs')

const NEW_PASSWORD = 'BrandNewPassword1!'

async function newVisitor(browser: Browser) {
	const context = await browser.newContext({ baseURL: test.info().project.use.baseURL })
	return { page: await context.newPage(), close: () => context.close() }
}

async function askForLink(page: Page, email: string) {
	await useFreshClientIp(page)
	await waitForHydration(page)
	await page.getByPlaceholder('Email').fill(email)
	await page.getByPlaceholder('Email').press('Enter')
	await expect(page.getByRole('heading', { name: 'Check your email' })).toBeVisible()
}

async function openLink(page: Page, link: string) {
	await useFreshClientIp(page)
	await page.goto(link)
}

async function savePassword(page: Page, password: string) {
	await page.getByPlaceholder('New password').fill(password)
	await page.getByPlaceholder('New password').press('Enter')
}

test('a forgotten password: ask, open the link, set a new one, and the old ways in stop working', async ({ page, browser }) => {
	const { email, password } = await signupFreshUser(page)
	const projectId = await createProject(page, 'Still here')
	await createApiKey(page)

	const visitor = await newVisitor(browser)
	const urls: string[] = []
	visitor.page.on('request', request => urls.push(request.url(), request.headers()['referer'] ?? ''))
	await visitor.page.goto(`/login?redirectTo=/tracker/${projectId}`)
	await visitor.page.getByRole('link', { name: 'Forgot password?' }).click()
	await visitor.page.waitForURL(/\/forgot-password/)
	await askForLink(visitor.page, email)
	const link = await newestResetLink(email)
	const token = new URL(link).hash.slice(1)
	expect(token).toHaveLength(43)

	// A mail scanner opening it, even with scripts on, doesn't use it up
	const scanner = await newVisitor(browser)
	const scanned = await scanner.page.request.get(link)
	expect(scanned.ok()).toBe(true)
	expect(scanned.headers()).toMatchObject({ 'referrer-policy': 'no-referrer', 'cache-control': 'no-store' })
	await openLink(scanner.page, link)
	await expect(scanner.page.getByRole('heading', { name: 'Set a new password' })).toBeVisible()
	await scanner.close()

	await openLink(visitor.page, link)
	await expect(visitor.page.getByText(email)).toBeVisible()
	await expect(visitor.page.getByText('Your API key stops working')).toBeVisible()
	await expect(visitor.page.getByText('Your other browsers are logged out')).toBeVisible()
	await expect(visitor.page.getByText(/Google/)).toHaveCount(0)
	await savePassword(visitor.page, 'short')
	await expect(visitor.page.getByText('Password is too short')).toBeVisible()
	await savePassword(visitor.page, NEW_PASSWORD)
	await visitor.page.waitForURL(`/tracker/${projectId}`)
	expect(urls.filter(url => url.includes(token))).toEqual([])

	// The browser that was logged in
	await page.goto('/profile')
	await page.waitForURL(/\/login/)
	await waitForHydration(page)
	await useFreshClientIp(page)
	await fillAuthForm(page, email, password)
	await page.getByRole('button', { name: 'Log In' }).click()
	await expect(page.getByText('Invalid email or password', { exact: true })).toBeVisible()
	await login(page, email, NEW_PASSWORD)

	const late = await newVisitor(browser)
	await openLink(late.page, link)
	await expect(late.page.getByRole('heading', { name: "This link doesn't work" })).toBeVisible()
	await expect(late.page.getByPlaceholder('New password')).toHaveCount(0)
	await late.page.getByRole('link', { name: 'Get a new link' }).click()
	await late.page.waitForURL('/forgot-password')
	await late.close()
	await visitor.close()
})

test('an address without an account looks the same, and gets no link', async ({ page }) => {
	const { email } = await signupFreshUser(page)
	const unknown = generateTestEmail()
	const seen = async (address: string) => {
		await page.context().clearCookies()
		await page.goto('/forgot-password')
		await askForLink(page, address)
		return (await page.locator('body').innerText()).replaceAll(address, 'ADDRESS')
	}
	expect(await seen(unknown)).toBe(await seen(email))
	// Asked after the unknown one, so its link would be here by now
	await newestResetLink(email)
	expect(resetLinks(unknown)).toEqual([])
})

test('a mistyped address can be fixed from the answer', async ({ page }) => {
	const { email } = await signupFreshUser(page)
	await page.context().clearCookies()
	await page.goto('/forgot-password')
	await askForLink(page, `x${email}`)
	await page.getByRole('button', { name: 'Change it' }).click()
	await expect(page.getByPlaceholder('Email')).toHaveValue(`x${email}`)
	await askForLink(page, email)
	await expect(page.getByText(email, { exact: true })).toBeVisible()
	await newestResetLink(email)
})

test('a link used elsewhere while this page was open, then a newer one in the same tab', async ({ page, browser }) => {
	const { email } = await signupFreshUser(page)
	const visitor = await newVisitor(browser)
	await visitor.page.goto('/forgot-password')
	await askForLink(visitor.page, email)
	const link = await newestResetLink(email)
	await openLink(visitor.page, link)
	await expect(visitor.page.getByRole('heading', { name: 'Set a new password' })).toBeVisible()

	const first = await newVisitor(browser)
	await openLink(first.page, link)
	await savePassword(first.page, NEW_PASSWORD)
	await first.page.waitForURL('/tracker/new')
	await first.close()

	await savePassword(visitor.page, 'TooLatePassword1!')
	await expect(visitor.page.getByRole('heading', { name: "This link doesn't work" })).toBeVisible()
	// A minute has to pass before the same address gets another, so this one is someone else's
	const other = await newVisitor(browser)
	const { email: otherEmail } = await signupFreshUser(other.page)
	await other.page.goto('/forgot-password')
	await askForLink(other.page, otherEmail)
	await openLink(visitor.page, await newestResetLink(otherEmail))
	await expect(visitor.page.getByText(otherEmail, { exact: true })).toBeVisible()
	await other.close()
	await visitor.close()
})

test('a check that fails can be tried again', async ({ page }) => {
	await useFreshClientIp(page)
	// Ten checks a minute are allowed, and the last of these is the eleventh
	await page.goto('/reset-password#made-up')
	const answered = page.getByRole('link', { name: 'Get a new link' }).or(page.getByRole('button', { name: 'Try again' }))
	await expect(answered).toBeVisible()
	for (let i = 0; i < 10; i++) {
		await page.reload()
		await expect(answered).toBeVisible()
	}
	await expect(page.getByText("Couldn't check your link.")).toBeVisible()
	await useFreshClientIp(page)
	await page.getByRole('button', { name: 'Try again' }).click()
	await expect(page.getByRole('heading', { name: "This link doesn't work" })).toBeVisible()
})

test('a link opened in a tab that shows a used one is checked again', async ({ page, browser }) => {
	const { email } = await signupFreshUser(page)
	const visitor = await newVisitor(browser)
	await openLink(visitor.page, '/reset-password#made-up')
	await expect(visitor.page.getByRole('heading', { name: "This link doesn't work" })).toBeVisible()
	await page.goto('/forgot-password')
	await askForLink(page, email)
	await openLink(visitor.page, await newestResetLink(email))
	await expect(visitor.page.getByRole('heading', { name: 'Set a new password' })).toBeVisible()
	await visitor.close()
})
