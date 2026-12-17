import { test, expect } from '@playwright/test'
import { createProject, PROJECT_URL, signupFreshUser, waitForHydration } from '../utils/fixtures'

// Each test signs up a fresh user so the project count is known exactly
test.describe('Project flow', () => {
	test('fresh user is sent from /tracker to /tracker/new, ?list shows the empty list', async ({ page }) => {
		await signupFreshUser(page)
		await expect(page).toHaveURL('/tracker/new')

		await page.goto('/tracker')
		await expect(page).toHaveURL('/tracker/new')
		await expect(page.getByRole('heading', { name: 'New project' })).toBeVisible()

		await page.goto('/tracker?list')
		await expect(page).toHaveURL('/tracker?list')
		await expect(page.getByRole('heading', { name: 'Your Projects' })).toBeVisible()
		await expect(page.getByRole('link', { name: 'New Project' })).toBeVisible()
	})

	test('creating a project from /tracker/new lands on its board', async ({ page }) => {
		await signupFreshUser(page)
		const projectName = `Board Project ${Date.now()}`

		await page.goto('/tracker/new')
		await waitForHydration(page)
		// The first project has nothing to cancel back to
		await expect(page.getByRole('link', { name: 'Cancel' })).toHaveCount(0)
		await page.getByRole('button', { name: /Start from scratch/ }).click()
		await page.getByLabel('Project name').fill(projectName)
		await page.getByRole('button', { name: 'Create project' }).click()

		await expect(page).toHaveURL(PROJECT_URL, { timeout: 15000 })
		await expect(page.getByText('Current / Backlog', { exact: true })).toBeVisible()
		await waitForHydration(page)

		// An empty project offers one input; the story lands in the Icebox, waiting for an estimate
		const first = page.getByRole('textbox', { name: 'Add a story' })
		await expect(first).toBeFocused()
		await expect(page.getByRole('link', { name: 'Connect a coding agent' })).toHaveAttribute('href', '/profile#api-keys')
		await first.fill('Invite teammates by email')
		await first.press('Enter')
		const card = page.getByRole('button', { name: 'Story: Invite teammates by email' })
		await expect(card).toBeVisible()
		await expect(card.getByRole('group', { name: 'Estimate' })).toBeVisible()
		await expect(first).toHaveCount(0)

		await page.reload()
		await expect(card).toBeVisible()

		// With a project to go back to, Cancel appears
		await page.goto('/tracker/new')
		await expect(page.getByRole('link', { name: 'Cancel' })).toHaveAttribute('href', '/tracker?list')
	})

	test('an empty project on a phone opens on the Icebox input', async ({ page }) => {
		await signupFreshUser(page)
		await createProject(page, `Phone Project ${Date.now()}`)
		await page.setViewportSize({ width: 390, height: 844 })
		await page.reload()
		await waitForHydration(page)
		await expect(page.getByRole('textbox', { name: 'Add a story' })).toBeVisible()
		expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390)
	})

	test('Connect an agent leads to a key with the full claude mcp add command', async ({ page, baseURL }) => {
		await signupFreshUser(page)
		await createProject(page, `Agent Project ${Date.now()}`)
		await page.getByRole('link', { name: 'Connect an agent' }).click()
		await page.waitForURL('/profile#api-keys')
		await waitForHydration(page)
		await page.getByLabel('Key name').fill('Claude Code')
		await page.getByRole('button', { name: 'Create key' }).click()
		const command = page.getByLabel('Command to connect Claude Code')
		await expect(command).toHaveText(
			new RegExp(`^claude mcp add --transport http tracker ${baseURL}/mcp --header "Authorization: Bearer lt_[\\w-]+"$`),
		)

		// A second key with the same name is refused in place, so presence can tell machines apart
		await page.getByLabel('Key name').fill('claude code')
		await page.getByRole('button', { name: 'Create key' }).click()
		await expect(page.getByRole('alert').filter({ hasText: 'already have' })).toHaveText(
			'You already have a key called claude code.',
		)
		await expect(page.getByLabel('Key name')).toHaveValue('claude code')
	})

	test('an unknown project shows the 404 page, not an error dump', async ({ page }) => {
		await signupFreshUser(page)
		const response = await page.goto('/tracker/doesnotexist123')
		expect(response?.status()).toBe(404)
		await expect(page.getByRole('heading', { name: 'Page not found' })).toBeVisible()
		await expect(page.getByText("This project doesn't exist, or it isn't shared with you.")).toBeVisible()
		await expect(page.getByRole('link', { name: 'Your projects' })).toHaveAttribute('href', '/tracker?list')
		await expect(page).toHaveTitle('Page not found · opentracker')
		await expect(page.locator('body')).not.toContainText('statusText')

		await page.goto('/no-such-page')
		await expect(page.getByRole('heading', { name: 'Page not found' })).toBeVisible()
		await expect(page.locator('meta[name="robots"]')).toHaveAttribute('content', 'noindex')
	})

	test('with one project /tracker opens the board and /tracker?list shows the list', async ({ page }) => {
		await signupFreshUser(page)
		const projectName = `Only Project ${Date.now()}`
		const projectId = await createProject(page, projectName)

		await page.goto('/tracker')
		await expect(page).toHaveURL(`/tracker/${projectId}`)
		await expect(page.getByText('Icebox', { exact: true }).first()).toBeVisible()

		await page.goto('/tracker?list')
		await expect(page).toHaveURL('/tracker?list')
		await expect(page.getByRole('heading', { name: 'Your Projects' })).toBeVisible()
		await expect(page.getByRole('link', { name: projectName })).toHaveAttribute('href', `/tracker/${projectId}`)
	})

	test('with two projects /tracker shows the list and links to each board', async ({ page }) => {
		await signupFreshUser(page)
		const first = `First Project ${Date.now()}`
		const second = `Second Project ${Date.now()}`
		const firstId = await createProject(page, first)
		await createProject(page, second)

		await page.goto('/tracker')
		await expect(page).toHaveURL('/tracker')
		await expect(page.getByRole('heading', { name: 'Your Projects' })).toBeVisible()
		await expect(page.getByRole('link', { name: first })).toBeVisible()
		await expect(page.getByRole('link', { name: second })).toBeVisible()

		await page.getByRole('link', { name: first }).click()
		await expect(page).toHaveURL(`/tracker/${firstId}`)
		await expect(page.getByText('Icebox', { exact: true }).first()).toBeVisible()
	})
})
