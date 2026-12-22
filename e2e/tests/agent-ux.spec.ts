import { test, expect, type Locator, type Page } from '@playwright/test'
import { boardActionSaved as saved, createProject, signupFreshUser, waitForHydration } from '../utils/fixtures'

const story = (page: Page, title: string): Locator => page.getByRole('button', { name: `Story: ${title}` })

async function addStory(page: Page, title: string) {
	await page.locator('[aria-label="Add story to Icebox"]:visible').first().click()
	const dialog = page.getByRole('dialog', { name: 'Add Story' })
	await dialog.locator('#title').fill(title)
	const done = saved(page, 'create')
	await dialog.getByRole('button', { name: 'Add to Icebox' }).click()
	await done
	await expect(story(page, title)).toBeVisible()
}

async function transition(page: Page, title: string, action: string) {
	// An unestimated feature shows 1 2 4 8 until it has points
	const estimate = story(page, title).getByRole('button', { name: 'Estimate 1 point' })
	if (action === 'Start' && (await estimate.isVisible())) {
		await estimate.click()
		await expect(estimate).toBeHidden()
	}
	const button = story(page, title).getByRole('button', { name: `${action} story` })
	const done = saved(page, 'transition')
	await button.click()
	await done
	await expect(button).toBeHidden()
}

async function deliver(page: Page, title: string) {
	await addStory(page, title)
	for (const action of ['Start', 'Finish', 'Deliver']) await transition(page, title, action)
}

test.describe('Agents on the board', () => {
	let projectId = ''
	test.beforeEach(async ({ page }) => {
		await signupFreshUser(page)
		projectId = await createProject(page, `Agent UX ${Date.now()}`)
		await waitForHydration(page)
	})

	test('rejecting with a reason leaves a "Rejected: " comment', async ({ page }) => {
		await deliver(page, 'Saved cards')
		await story(page, 'Saved cards').getByRole('button', { name: 'Reject story' }).click()
		const reason = page.getByLabel('Reason for rejecting')
		await expect(reason).toBeFocused()
		await reason.fill('Last four digits missing on Safari')
		const done = saved(page, 'transition')
		await reason.press('Enter')
		await done
		await expect(story(page, 'Saved cards').getByRole('button', { name: 'Restart story' })).toBeVisible()
		await story(page, 'Saved cards').click()
		await expect(page.getByText('Rejected: Last four digits missing on Safari')).toBeVisible()
	})

	test('Esc and the cancel button keep it delivered, Enter on an empty box rejects without a reason', async ({ page }) => {
		await deliver(page, 'Guest basket')
		const card = story(page, 'Guest basket')
		await card.getByRole('button', { name: 'Reject story' }).click()
		await page.getByRole('button', { name: 'Cancel reject' }).click()
		await expect(card.getByRole('button', { name: 'Accept story' })).toBeVisible()

		await card.getByRole('button', { name: 'Reject story' }).click()
		await page.getByLabel('Reason for rejecting').fill('Half typed')
		await page.getByLabel('Reason for rejecting').press('Escape')
		await expect(page.getByLabel('Reason for rejecting')).toBeHidden()
		await expect(card.getByRole('button', { name: 'Accept story' })).toBeVisible()

		await card.getByRole('button', { name: 'Reject story' }).click()
		await expect(page.getByLabel('Reason for rejecting')).toHaveValue('')
		const done = saved(page, 'transition')
		await page.getByLabel('Reason for rejecting').press('Enter')
		await done
		await expect(card.getByRole('button', { name: 'Restart story' })).toBeVisible()
		await card.click()
		await expect(page.getByText(/^Rejected:/)).toHaveCount(0)
	})

	test('a proof link set on the card shows beside Accept on a delivered story and opens in a new tab', async ({ page }) => {
		await deliver(page, 'Order email')
		await story(page, 'Order email').click()
		const proof = page.getByRole('textbox', { name: 'Proof' })
		await proof.fill('not a link')
		await proof.press('Enter')
		await expect(page.getByText('Use an http or https link.')).toBeVisible()
		await proof.fill('https://github.com/acme/shop/pull/409')
		const done = saved(page, 'update')
		await proof.press('Enter')
		await done

		const link = story(page, 'Order email').getByRole('link', { name: 'Open github.com/acme/shop/pull/409' })
		await expect(link).toHaveAttribute('href', 'https://github.com/acme/shop/pull/409')
		await expect(link).toHaveAttribute('target', '_blank')
		await expect(link).toHaveAttribute('rel', /noopener/)
		await expect(story(page, 'Order email').getByRole('button', { name: 'Accept story' })).toBeVisible()
	})

	test('a story an agent starts through the MCP shows whose agent it is on its card', async ({ page }) => {
		await page.goto('/profile')
		await waitForHydration(page)
		await page.getByRole('button', { name: 'Create a key and copy the command' }).click()
		const command = page.getByLabel('Command to connect Claude Code')
		await expect(command).toContainText('Bearer lt_')
		const key = /Bearer (lt_[\w-]+)/.exec((await command.textContent()) ?? '')?.[1]

		const res = await page.request.post('/mcp', {
			headers: { Authorization: `Bearer ${key}`, Accept: 'application/json, text/event-stream' },
			data: {
				jsonrpc: '2.0',
				id: 1,
				method: 'tools/call',
				params: { name: 'create_story', arguments: { projectId, title: 'Apple Pay', state: 'started' } },
			},
		})
		expect(res.ok()).toBe(true)

		await page.goto(`/tracker/${projectId}`)
		await waitForHydration(page)
		const presence = story(page, 'Apple Pay').getByTestId('started-by')
		await expect(presence).toContainText(/e2e-[\w-]+ · Claude Code/)
		await expect(presence).toContainText('now')
		await expect(presence).toHaveAttribute('title', /^Started by e2e-[\w-]+ with Claude Code /)
		// A screen reader hears it with the card, which is a button
		await expect(page.getByRole('button', { name: 'Story: Apple Pay' })).toHaveAccessibleDescription(
			/^Started by e2e-[\w-]+ with Claude Code /,
		)

		await transition(page, 'Apple Pay', 'Finish')
		await expect(story(page, 'Apple Pay').getByTestId('started-by')).toHaveCount(0)
	})

	test('a key is renamed in place: Esc cancels, a taken name says so, Enter saves', async ({ page }) => {
		await page.goto('/profile')
		await waitForHydration(page)
		const create = page.getByRole('button', { name: 'Create a key and copy the command' })
		await create.click()
		await page.getByRole('button', { name: 'Done' }).click()
		await create.click()
		await expect(page.getByText('Key created for Claude Code 2')).toBeVisible()

		const pencil = page.getByRole('button', { name: 'Rename Claude Code 2' })
		const input = page.getByLabel('New name for Claude Code 2')
		await pencil.click()
		await expect(input).toBeFocused()
		await input.fill('Half typed')
		await input.press('Escape')
		await expect(input).toBeHidden()
		await expect(pencil).toBeFocused()

		await pencil.click()
		await expect(input).toHaveValue('Claude Code 2')
		await input.fill('claude code')
		await input.press('Enter')
		await expect(page.getByRole('alert')).toHaveText('You already have a key called claude code.')
		await expect(input).toHaveValue('claude code')
		await input.fill('Mac mini')
		await input.press('Enter')
		await expect(page.getByRole('button', { name: 'Rename Mac mini' })).toBeFocused()
		await expect(page.getByText('Key created for Mac mini')).toBeVisible()

		await page.reload()
		await expect(page.getByRole('button', { name: 'Rename Mac mini' })).toBeVisible()
	})
})
