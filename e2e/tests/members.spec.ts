import { test, expect, type Browser, type Locator, type Page } from '@playwright/test'
import { z } from 'zod'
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

// Keeps every change made on the Members page from reaching the server until released
async function holdChanges(page: Page) {
	const gate = Promise.withResolvers<void>()
	await page.route(
		url => url.pathname.endsWith('/members.data'),
		async route => {
			if (route.request().method() === 'POST') await gate.promise
			await route.continue()
		},
	)
	return {
		release: async () => {
			const saved = page.waitForResponse(r => r.request().method() === 'POST')
			gate.resolve()
			await saved
		},
	}
}

async function removeMember(page: Page, email: string) {
	const name = email.slice(0, email.indexOf('@'))
	const row = page
		.getByRole('region', { name: /^People/ })
		.getByRole('listitem')
		.filter({ hasText: email })
	await expect(row.getByRole('combobox', { name: `Role for ${name}` })).toHaveValue('member')
	await row.getByRole('button', { name: 'Remove', exact: true }).click()
	const removed = page.waitForResponse(r => r.request().method() === 'POST' && r.url().includes('/members'))
	await row.getByRole('button', { name: `Remove ${name}` }).click()
	await removed
	await expect(row).toHaveCount(0)
}

async function createApiKey(page: Page): Promise<string> {
	await page.goto('/profile')
	await waitForHydration(page)
	await page.getByRole('button', { name: 'Create a key and copy the command' }).click()
	const command = page.getByLabel('Command to connect Claude Code')
	await expect(command).toContainText('Bearer lt_')
	return z.string().parse(/Bearer (lt_[\w-]+)/.exec((await command.textContent()) ?? '')?.[1])
}

const ToolReply = z.object({ result: z.object({ content: z.array(z.object({ text: z.string() })).min(1) }) })

async function callTool(page: Page, key: string, name: string, args: Record<string, unknown>): Promise<unknown> {
	const res = await page.request.post('/mcp', {
		headers: { Authorization: `Bearer ${key}`, Accept: 'application/json, text/event-stream' },
		data: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } },
	})
	expect(res.ok()).toBe(true)
	const { result } = ToolReply.parse(await res.json())
	return JSON.parse(result.content[0].text)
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
			await removeMember(page, memberEmail)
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

	test("an agent's next_story gets a removed member's story", async ({ page, browser }) => {
		test.setTimeout(90_000)
		const owner = await signupFreshUser(page)
		const projectId = await createProject(page, 'Team board')
		await waitForHydration(page)
		const key = await createApiKey(page)
		await page.goto(`/tracker/${projectId}/members`)
		await waitForHydration(page)
		const memberEmail = generateTestEmail()
		const member = await acceptAsNewUser(browser, await invite(page, memberEmail, 'member'), memberEmail, projectId)
		await member.close()
		await callTool(page, key, 'create_story', { projectId, title: 'Handed back', state: 'unstarted', owners: [memberEmail] })
		expect(await callTool(page, key, 'next_story', { projectId })).toMatchObject({ story: null, counts: { ownedByOthers: 1 } })

		await page.reload()
		await waitForHydration(page)
		await removeMember(page, memberEmail)

		const next = await callTool(page, key, 'next_story', { projectId })
		expect(next).toMatchObject({
			started: true,
			story: { title: 'Handed back', state: 'started', owners: [owner.email] },
		})
		// The board says who owns it now, and its history who took the member off
		await page.goto(`/tracker/${projectId}`)
		await waitForHydration(page)
		await expect(story(page, 'Handed back').getByTestId('started-by')).toContainText('Claude Code')
		const { story: started } = z.object({ story: z.object({ id: z.string() }) }).parse(next)
		const ownerName = owner.email.slice(0, owner.email.indexOf('@'))
		expect(await callTool(page, key, 'get_story', { projectId, storyId: started.id })).toMatchObject({
			history: expect.arrayContaining([
				expect.objectContaining({ field: 'owner', actor: ownerName, oldValue: memberEmail, newValue: null }),
			]),
		})
	})

	test('a role change shows at once and keeps the person in the list', async ({ page, browser }) => {
		test.setTimeout(90_000)
		await signupFreshUser(page)
		const projectId = await createProject(page, 'Team board')
		await page.goto(`/tracker/${projectId}/members`)
		await waitForHydration(page)
		const email = generateTestEmail()
		const member = await acceptAsNewUser(browser, await invite(page, email, 'member'), email, projectId)
		await member.close()
		await page.reload()
		await waitForHydration(page)

		const role = page.getByRole('combobox', { name: `Role for ${email.slice(0, email.indexOf('@'))}` })
		const held = await holdChanges(page)
		await role.focus()
		const sent = page.waitForRequest(r => r.method() === 'POST')
		await role.selectOption('viewer')
		await sent
		await expect(role).toHaveValue('viewer')
		await expect(role).toBeFocused()
		await held.release()
		await page.reload()
		await expect(role).toHaveValue('viewer')
	})

	test('revoking an invite takes its link off the page at once', async ({ page }) => {
		await signupFreshUser(page)
		const projectId = await createProject(page, 'Team board')
		await page.goto(`/tracker/${projectId}/members`)
		await waitForHydration(page)
		const [first, second] = [generateTestEmail(), generateTestEmail()]
		await invite(page, first, 'member')
		await invite(page, second, 'member')
		const row = (email: string) => page.getByRole('button', { name: `Revoke invite for ${email}` })
		const offered = page.getByRole('textbox', { name: `Invite link for ${second}` })

		// Another invite's revoke leaves it alone
		await row(first).click()
		await expect(row(first)).toHaveCount(0)
		await expect(offered).toBeVisible()

		const held = await holdChanges(page)
		const sent = page.waitForRequest(r => r.method() === 'POST')
		await row(second).click()
		await sent
		await expect(row(second)).toHaveCount(0)
		await expect(offered).toHaveCount(0)
		await held.release()
		await expect(page.getByRole('heading', { name: /^Invited/ })).toHaveCount(0)
		await expect(offered).toHaveCount(0)
	})

	test('a long email is readable in full on a phone, in the invite panel and the list', async ({ page }) => {
		await page.setViewportSize({ width: 390, height: 844 })
		await signupFreshUser(page)
		const projectId = await createProject(page, 'Team board')
		await page.goto(`/tracker/${projectId}/members`)
		await waitForHydration(page)
		const email = `${'someone.with.a.very.long.address.'.repeat(2)}${Date.now()}@test.leantracker.app`
		await invite(page, email, 'member')
		for (const text of [page.getByText(`Send ${email} this link to join.`), page.getByRole('listitem').getByText(email)]) {
			const overflow = await text.evaluate(el => [el, el.parentElement].map(box => (box ? box.scrollWidth - box.clientWidth : 0)))
			expect(Math.max(...overflow)).toBeLessThanOrEqual(0)
		}
	})
})
