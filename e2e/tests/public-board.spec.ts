import { test, expect, type Browser, type Locator, type Page } from '@playwright/test'
import { createProject, signupFreshUser, waitForHydration } from '../utils/fixtures'

const story = (page: Page, title: string): Locator => page.getByRole('button', { name: `Story: ${title}` })

async function addStory(page: Page, title: string, description: string) {
	await page.locator('[aria-label="Add story to Icebox"]:visible').first().click()
	const dialog = page.getByRole('dialog', { name: 'Add Story' })
	await dialog.locator('#title').fill(title)
	await dialog.locator('#description').fill(description)
	// The optimistic card has no number yet, so wait for the real one before anyone opens it
	const created = page.waitForResponse(r => r.request().method() === 'GET' && r.url().includes('.data'))
	await dialog.getByRole('button', { name: 'Add to Icebox' }).click()
	await created
	await expect(dialog).toBeHidden()
	await expect(story(page, title)).toBeVisible()
}

async function addComment(page: Page, title: string, content: string) {
	const card = story(page, title)
	await card.getByText(title, { exact: true }).click()
	await card.getByPlaceholder(/Write a comment/).fill(content)
	const saved = page.waitForResponse(
		r => r.request().method() === 'POST' && (r.request().postData() ?? '').includes('addComment'),
	)
	await card.getByRole('button', { name: 'Comment', exact: true }).click()
	await saved
	await page.keyboard.press('Escape')
}

async function setPublic(page: Page, on: boolean) {
	await page.getByRole('button', { name: /^Sharing/ }).click()
	const dialog = page.getByRole('dialog', { name: 'Sharing' })
	const toggle = dialog.getByRole('switch', { name: 'Public project' })
	if ((await toggle.getAttribute('aria-checked')) !== String(on)) {
		const saved = page.waitForResponse(
			r => r.request().method() === 'POST' && (r.request().postData() ?? '').includes('setPublic'),
		)
		await toggle.click()
		await saved
	}
	await expect(toggle).toHaveAttribute('aria-checked', String(on))
	return dialog
}

// A second, signed-out browser on the same server
async function visitor(browser: Browser) {
	const context = await browser.newContext({ baseURL: test.info().project.use.baseURL })
	return { page: await context.newPage(), close: () => context.close() }
}

test.describe('Public boards', () => {
	test('a signed-out visitor sees a public board read-only', async ({ page, browser }) => {
		await signupFreshUser(page)
		const name = `Open board ${Date.now()}`
		const projectId = await createProject(page, name)
		await waitForHydration(page)
		await addStory(page, 'Ship public boards', 'Anyone can **watch** the work.')
		await addComment(page, 'Ship public boards', 'Started on the toggle')

		const dialog = await setPublic(page, true)
		await expect(dialog.getByRole('textbox', { name: 'Public link' })).toHaveValue(new RegExp(`/tracker/${projectId}$`))
		await expect(dialog.getByRole('button', { name: 'Copy link' })).toBeVisible()
		await page.keyboard.press('Escape')
		await expect(page.getByRole('button', { name: /^Sharing/ })).toContainText('Public')

		const guest = await visitor(browser)
		try {
			const res = await guest.page.goto(`/tracker/${projectId}`)
			expect(res?.status()).toBe(200)
			await waitForHydration(guest.page)
			await expect(guest.page).toHaveTitle(`${name} · opentracker`)
			await expect(guest.page.locator('meta[name="robots"]')).toHaveAttribute('content', 'index, follow')
			await expect(guest.page.locator('meta[property="og:title"]')).toHaveAttribute('content', `${name} · opentracker`)

			await expect(story(guest.page, 'Ship public boards')).toBeVisible()
			await expect(guest.page.getByText('View only').first()).toBeVisible()
			await expect(guest.page.getByRole('link', { name: 'Start your own project' }).first()).toHaveAttribute('href', '/signup')
			await expect(guest.page.getByRole('button', { name: 'Add Story' })).toHaveCount(0)
			await expect(guest.page.locator('[aria-label^="Add story"]')).toHaveCount(0)
			await expect(guest.page.getByRole('button', { name: /^Sharing/ })).toHaveCount(0)
			await expect(story(guest.page, 'Ship public boards').getByRole('button', { name: /story$/ })).toHaveCount(0)
			await expect(guest.page.getByRole('checkbox', { name: 'Select story' })).toHaveCount(0)

			// The add-story shortcut does nothing for a visitor
			await guest.page.keyboard.press('a')
			await expect(guest.page.getByRole('dialog', { name: 'Add Story' })).toHaveCount(0)

			const card = story(guest.page, 'Ship public boards')
			await card.getByText('Ship public boards', { exact: true }).click()
			await expect(card.getByText('watch')).toBeVisible()
			await expect(card.getByText('Started on the toggle')).toBeVisible()
			await expect(card.getByLabel('Story title')).toHaveCount(0)
			await expect(card.getByPlaceholder(/Write a comment/)).toHaveCount(0)
			await expect(card.getByRole('button', { name: 'Delete story' })).toHaveCount(0)
			await expect(card.getByText('Demo User')).toHaveCount(0)

			// History without the owner's email, and nothing to revert
			await card.getByRole('button', { name: 'History' }).click()
			const history = card.getByRole('region', { name: 'History' })
			await expect(history.getByText('Owner created this')).toBeVisible()
			await expect(history.getByRole('button', { name: /^Revert/ })).toHaveCount(0)
			await expect(history.getByText('@')).toHaveCount(0)
		} finally {
			await guest.close()
		}
	})

	test('a private board sends a signed-out visitor to log in and 404s for another user', async ({ page, browser }) => {
		await signupFreshUser(page)
		const projectId = await createProject(page, `Private board ${Date.now()}`)

		const guest = await visitor(browser)
		try {
			await guest.page.goto(`/tracker/${projectId}`)
			await expect(guest.page).toHaveURL(/\/login/)

			await signupFreshUser(guest.page)
			const res = await guest.page.goto(`/tracker/${projectId}`)
			expect(res?.status()).toBe(404)
		} finally {
			await guest.close()
		}
	})

	test('turning sharing off hides the board again', async ({ page, browser }) => {
		await signupFreshUser(page)
		const projectId = await createProject(page, `Toggle board ${Date.now()}`)
		await waitForHydration(page)
		await expect(page.locator('meta[name="robots"]')).toHaveAttribute('content', 'noindex')
		await setPublic(page, true)
		await page.keyboard.press('Escape')
		await setPublic(page, false)
		await page.keyboard.press('Escape')
		await expect(page.getByRole('button', { name: /^Sharing/ })).toContainText('Private')

		const guest = await visitor(browser)
		try {
			await guest.page.goto(`/tracker/${projectId}`)
			await expect(guest.page).toHaveURL(/\/login/)
		} finally {
			await guest.close()
		}
	})
})
