import { randomUUID } from 'node:crypto'
import { test, expect, type Browser, type Page } from '@playwright/test'
import { GOOGLE_ON, startFakeGoogle, type FakePerson } from '../utils/fakeGoogle'
import {
	createApiKey,
	createProject,
	fillAuthForm,
	generateTestEmail,
	login,
	openBoard,
	signupFreshUser,
	useFreshClientIp,
	waitForHydration,
} from '../utils/fixtures'
import { newestResetLink } from '../utils/serverLog'

test.skip(!GOOGLE_ON, 'needs the dev server pointed at the fake Google')

let google: Awaited<ReturnType<typeof startFakeGoogle>>
test.beforeAll(async () => {
	google = await startFakeGoogle()
})
test.afterAll(() => google.stop())

const personFor = (email = generateTestEmail()): FakePerson => ({ sub: randomUUID(), email })

async function continueWithGoogle(page: Page, person: FakePerson | 'cancel', path = '/login') {
	google.next(person)
	await useFreshClientIp(page)
	await page.goto(path)
	await page.getByRole('link', { name: 'Continue with Google' }).click()
}

async function newVisitor(browser: Browser) {
	const context = await browser.newContext({ baseURL: test.info().project.use.baseURL })
	return { page: await context.newPage(), close: () => context.close() }
}

async function expectSignedInAs(page: Page, email: string) {
	await page.goto('/profile')
	await expect(page.locator('#email')).toHaveValue(email)
}

test('signs up from the signup page, logs out and signs back in to the same account', async ({ page }) => {
	const person = personFor()
	await continueWithGoogle(page, person, '/signup')
	await page.waitForURL('/tracker/new')
	const projectId = await createProject(page, 'Mine')

	await page.goto('/profile')
	await waitForHydration(page)
	await page.getByRole('button', { name: 'Log out' }).click()
	await page.waitForURL('/')
	await continueWithGoogle(page, person, `/login?redirectTo=/tracker/${projectId}`)
	await page.waitForURL(`/tracker/${projectId}`)
	await expectSignedInAs(page, person.email)
})

test('the button shows it is working while Google loads, and is ready again after Back', async ({ page }) => {
	// An empty answer leaves the browser on this page, as a slow one would
	await page.route('**/auth/google', route => route.fulfill({ status: 204 }))
	await page.goto('/login')
	await waitForHydration(page)
	const button = page.getByRole('link', { name: 'Continue with Google' })
	await button.click()
	await expect(button).toHaveAttribute('aria-busy', 'true')
	await expect(button.locator('.animate-spin')).toBeVisible()
	// What a browser sends when Back brings the page out of its cache; headless Chromium has that cache off
	await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true })))
	await expect(button).toHaveAttribute('aria-busy', 'false')
	await expect(button.locator('.animate-spin')).toHaveCount(0)
})

test('a Google-only account can set a password and change it, but not its email', async ({ page }) => {
	const person = personFor()
	await continueWithGoogle(page, person)
	await page.waitForURL('/tracker/new')
	await page.goto('/profile')
	await waitForHydration(page)
	await expect(page.locator('#email')).not.toBeEditable()
	await expect(page.locator('#email')).toHaveAccessibleDescription('From your Google account')
	await page.getByLabel('New Password').fill('FirstPassword1!')
	await page.getByRole('button', { name: 'Set Password' }).click()
	await page.waitForURL('/profile?updated=password')
	await expect(page.getByText('Password saved, and your other browsers are logged out.')).toBeVisible()
	await expect(page.locator('#email')).not.toBeEditable()

	await page.getByLabel('Current Password').fill('FirstPassword1!')
	await page.getByLabel('New Password').fill('SecondPassword1!')
	const saved = page.waitForResponse(r => r.request().method() === 'POST' && r.url().includes('/profile'))
	await page.getByRole('button', { name: 'Change Password' }).click()
	await saved
	await expect(page.getByLabel('Current Password')).toHaveValue('')
	await page.context().clearCookies()
	await login(page, person.email, 'SecondPassword1!')
})

test('connects to an account with a password once the password is given', async ({ page, browser }) => {
	const { email, password } = await signupFreshUser(page)
	const person = personFor(email)
	const visitor = await newVisitor(browser)
	await continueWithGoogle(visitor.page, person)
	await visitor.page.waitForURL('/auth/google/connect')
	await waitForHydration(visitor.page)

	await visitor.page.getByPlaceholder('Password').fill('NotThePassword1!')
	await visitor.page.getByRole('button', { name: 'Connect Google' }).click()
	await expect(visitor.page.getByRole('alert').filter({ hasText: 'Incorrect password' })).toBeVisible()

	await visitor.page.getByPlaceholder('Password').fill(password)
	await visitor.page.getByRole('button', { name: 'Connect Google' }).click()
	await visitor.page.waitForURL('/tracker/new')
	await expectSignedInAs(visitor.page, email)
	// The first browser stays logged in
	await expectSignedInAs(page, email)
	await visitor.close()

	const later = await newVisitor(browser)
	await continueWithGoogle(later.page, person)
	await later.page.waitForURL('/tracker/new')
	await later.close()
})

test('asks for the password even when the browser is logged in to the account, and offers no way around it', async ({ page }) => {
	const { email, password } = await signupFreshUser(page)
	await continueWithGoogle(page, personFor(email))
	await page.waitForURL('/auth/google/connect')
	await waitForHydration(page)
	// Google does not vouch for this address, so only the password proves whose account it is
	await expect(page.getByText("I don't know the password")).toHaveCount(0)
	await expect(page.getByRole('link', { name: 'Forgot password?' })).toBeVisible()
	await page.getByPlaceholder('Password').fill(password)
	await page.getByRole('button', { name: 'Connect Google' }).click()
	await page.waitForURL('/tracker/new')
	await expectSignedInAs(page, email)
})

test('connecting without the password ends the old session, key and password, and keeps projects', async ({ page, browser }) => {
	const { email, password } = await signupFreshUser(page)
	const projectId = await createProject(page, 'Kept')
	const key = await createApiKey(page)
	const callMcp = () =>
		page.request.post('/mcp', {
			headers: { Authorization: `Bearer ${key}`, Accept: 'application/json, text/event-stream' },
			data: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'list_projects', arguments: {} } },
		})
	expect((await callMcp()).status()).toBe(200)
	await openBoard(page, projectId)

	const owner = await newVisitor(browser)
	await continueWithGoogle(owner.page, { ...personFor(email), hd: 'example.com' })
	await owner.page.waitForURL('/auth/google/connect')
	await waitForHydration(owner.page)
	const consequence = owner.page.getByText('The password and all API keys stop working')
	await expect(consequence).toBeHidden()
	await expect(owner.page.getByRole('link', { name: 'Forgot password?' })).toHaveCount(0)
	await owner.page.getByText("I don't know the password").click()
	await expect(consequence).toBeVisible()
	await owner.page.getByRole('button', { name: 'Remove password and connect' }).click()
	await owner.page.waitForURL(`/tracker/${projectId}`)
	await owner.close()

	// The board left open elsewhere loses its socket and finds itself logged out
	await page.waitForURL(/\/login/)
	await page.goto('/tracker')
	await expect(page).toHaveURL(/\/login\?/)
	expect((await callMcp()).status()).toBe(401)
	await useFreshClientIp(page)
	await waitForHydration(page)
	await fillAuthForm(page, email, password)
	await page.getByRole('button', { name: 'Log In' }).click()
	await expect(page.getByText('Invalid email or password', { exact: true })).toBeVisible()
})

test('a password reset disconnects Google, says so first, and the new password connects it again', async ({ page, browser }) => {
	const person = personFor()
	await continueWithGoogle(page, person)
	await page.waitForURL('/tracker/new')

	const visitor = await newVisitor(browser)
	await useFreshClientIp(visitor.page)
	await visitor.page.goto('/forgot-password')
	await waitForHydration(visitor.page)
	await visitor.page.getByPlaceholder('Email').fill(person.email)
	await visitor.page.getByRole('button', { name: 'Email me a link' }).click()
	await expect(visitor.page.getByRole('heading', { name: 'Check your email' })).toBeVisible()
	await visitor.page.goto(await newestResetLink(person.email))
	await expect(visitor.page.getByText(/^Continue with Google stops working until you connect it again/)).toBeVisible()
	await visitor.page.getByPlaceholder('New password').fill('BrandNewPassword1!')
	await visitor.page.getByRole('button', { name: 'Save and log in' }).click()
	await visitor.page.waitForURL('/tracker/new')
	await visitor.close()

	const later = await newVisitor(browser)
	await continueWithGoogle(later.page, person)
	await later.page.waitForURL('/auth/google/connect')
	await waitForHydration(later.page)
	await later.page.getByPlaceholder('Password').fill('BrandNewPassword1!')
	await later.page.getByRole('button', { name: 'Connect Google' }).click()
	await later.page.waitForURL('/tracker/new')
	await later.close()
})

test('refuses a different Google account for a connected address', async ({ page, browser }) => {
	const person = personFor()
	await continueWithGoogle(page, person)
	await page.waitForURL('/tracker/new')
	const other = await newVisitor(browser)
	await continueWithGoogle(other.page, personFor(person.email))
	await expect(other.page.getByText(`${person.email} is connected to a different Google account.`, { exact: true })).toBeVisible()
	await expect(other.page).toHaveURL('/login')
	await other.close()
})

test('cancelling goes back to login and still heads to the same place', async ({ page }) => {
	await continueWithGoogle(page, 'cancel', '/login?redirectTo=%2Fprofile')
	await expect(page.getByText('Google sign-in was cancelled.', { exact: true })).toBeVisible()
	await expect(page).toHaveURL('/login?redirectTo=%2Fprofile')
	await continueWithGoogle(page, personFor(), page.url())
	await page.waitForURL('/profile')
})

test('an invite is accepted through Google, and another address lands on the wrong email page', async ({ page, browser }) => {
	await signupFreshUser(page)
	const projectId = await createProject(page, 'Team')
	const email = generateTestEmail()
	await page.goto(`/tracker/${projectId}/members`)
	await waitForHydration(page)
	await page.locator('#invite-email').fill(email)
	await page.getByRole('button', { name: 'Invite', exact: true }).click()
	const link = page.getByRole('textbox', { name: `Invite link for ${email}` })
	await expect(link).toHaveValue(/\/invite\//)
	const invite = await link.inputValue()

	const stranger = await newVisitor(browser)
	await continueWithGoogle(stranger.page, personFor(), invite)
	await expect(stranger.page.getByRole('heading', { name: `This invite is for ${email}` })).toBeVisible()
	await stranger.close()

	const invitee = await newVisitor(browser)
	await continueWithGoogle(invitee.page, personFor(email), invite)
	await invitee.page.waitForURL(/\/invite\//)
	await waitForHydration(invitee.page)
	await invitee.page.getByRole('button', { name: 'Join Team' }).click()
	await invitee.page.waitForURL(`/tracker/${projectId}`)
	await invitee.close()
})
