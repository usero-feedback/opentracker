import { test, expect } from '@playwright/test'
import { boardActionSaved, createProject, PROJECT_URL, signupFreshUser, waitForHydration } from '../utils/fixtures'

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

		// Each column's add row says where the story goes, and stays put for the next one
		const toIcebox = page.getByRole('textbox', { name: 'Add a story to the Icebox' })
		await expect(toIcebox).toBeFocused()
		const icebox = page.locator('[data-column="icebox-column"]')
		await expect(icebox.getByRole('link', { name: 'Connect an agent' })).toHaveAttribute('href', '/profile#api-keys')
		for (const title of ['Invite teammates by email', 'Pay by card']) {
			await page.keyboard.type(title)
			await page.keyboard.press('Enter')
			await expect(icebox.getByRole('button', { name: `Story: ${title}` })).toBeVisible()
			await expect(toIcebox).toBeFocused()
			await expect(toIcebox).toHaveValue('')
		}
		const card = page.getByRole('button', { name: 'Story: Invite teammates by email' })
		await expect(card.getByRole('group', { name: 'Estimate' })).toBeVisible()

		const toCurrent = page.getByRole('textbox', { name: 'Add a story to Current' })
		await toCurrent.fill('Fix the footer')
		const created = boardActionSaved(page, 'create')
		await toCurrent.press('Enter')
		await created
		const current = page.locator('[data-column="current-column"]')
		await expect(current.getByRole('button', { name: 'Story: Fix the footer' })).toBeVisible()

		// The full form takes over what is typed
		await toIcebox.fill('Half an idea')
		await page.getByRole('button', { name: 'Add story to Icebox' }).click()
		await expect(page.getByRole('dialog', { name: 'Add Story' }).locator('#title')).toHaveValue('Half an idea')
		// Cancelling it leaves the title in the row; adding from it empties the row
		await page.keyboard.press('Escape')
		await expect(page.getByRole('dialog', { name: 'Add Story' })).toBeHidden()
		await expect(toIcebox).toHaveValue('Half an idea')
		await page.getByRole('button', { name: 'Add story to Icebox' }).click()
		await page.getByRole('dialog', { name: 'Add Story' }).getByRole('button', { name: 'Add to Icebox' }).click()
		await expect(icebox.getByRole('button', { name: 'Story: Half an idea' })).toBeVisible()
		await expect(toIcebox).toHaveValue('')

		await page.reload()
		await expect(card).toBeVisible()
		await expect(current.getByRole('button', { name: 'Story: Fix the footer' })).toBeVisible()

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
		await expect(page.getByRole('textbox', { name: 'Add a story to the Icebox' })).toBeVisible()
		expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390)
	})

	test('Connect an agent only ever shows a command with a real key in it', async ({ page, context, baseURL }) => {
		await context.grantPermissions(['clipboard-read', 'clipboard-write'])
		await signupFreshUser(page)
		await createProject(page, `Agent Project ${Date.now()}`)
		await page.getByRole('link', { name: 'Connect an agent' }).first().click()
		await page.waitForURL('/profile#api-keys')
		await waitForHydration(page)
		const command = page.getByLabel('Command to connect Claude Code')
		const create = page.getByRole('button', { name: 'Create a key and copy the command' })
		const fullCommand = new RegExp(
			`^claude mcp add --transport http tracker ${baseURL}/mcp --header "Authorization: Bearer lt_[\\w-]+"$`,
		)
		await expect(create).toBeVisible()
		await expect(command).toHaveCount(0)

		await create.click()
		await expect(page.getByText('Key created for Claude Code', { exact: true })).toBeVisible()
		await expect(command).toHaveText(fullCommand)
		await expect(create).toHaveCount(0)
		const first = (await command.textContent()) ?? ''
		await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(first)

		// Coming back later: the key is gone for good, so the way to a working command is another key
		await page.reload()
		await waitForHydration(page)
		await expect(command).toHaveCount(0)
		await create.click()
		await expect(page.getByText('Key created for Claude Code 2', { exact: true })).toBeVisible()
		await expect(command).toHaveText(fullCommand)
		await expect(command).not.toHaveText(first)

		await page.getByRole('button', { name: 'Done' }).click()
		await expect(command).toHaveCount(0)
		await expect(create).toBeVisible()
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
