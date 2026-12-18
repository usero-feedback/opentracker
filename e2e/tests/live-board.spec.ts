import { test, expect, type Browser, type Locator, type Page } from '@playwright/test'
import { z } from 'zod'
import { boardActionSaved, createProject, signupFreshUser, waitForHydration } from '../utils/fixtures'

const story = (page: Page, title: string): Locator => page.getByRole('button', { name: `Story: ${title}` })

// Opens the board and waits for its live socket, then marks the window so a reload would show
async function openBoard(page: Page, projectId: string): Promise<void> {
	const socket = page.waitForEvent('websocket', ws => ws.url().endsWith(`/tracker/${projectId}/live`))
	await page.goto(`/tracker/${projectId}`)
	await waitForHydration(page)
	await socket
	await page.evaluate(() => document.documentElement.setAttribute('data-not-reloaded', 'yes'))
	// The handshake finishes just after the socket is created
	await page.waitForTimeout(500)
}

async function expectNotReloaded(page: Page): Promise<void> {
	await expect(page.locator('html')).toHaveAttribute('data-not-reloaded', 'yes')
}

async function addStory(page: Page, title: string): Promise<void> {
	await page.locator('[aria-label="Add story to Icebox"]:visible').first().click()
	const dialog = page.getByRole('dialog', { name: 'Add Story' })
	await dialog.locator('#title').fill(title)
	await dialog.getByRole('button', { name: 'Add to Icebox' }).click()
	await expect(dialog).toBeHidden()
	await expect(story(page, title)).toBeVisible()
}

async function createApiKey(page: Page): Promise<string> {
	await page.goto('/profile')
	await waitForHydration(page)
	await page.getByLabel('Key name').fill('live e2e')
	await page.getByRole('button', { name: 'Create key' }).click()
	const command = page.getByLabel('Command to connect Claude Code')
	await expect(command).toContainText('Bearer lt_')
	return z.string().parse(/Bearer (lt_[\w-]+)/.exec((await command.textContent()) ?? '')?.[1])
}

let rpcId = 0
// Calls an MCP tool and returns its parsed JSON answer
async function mcpResult(page: Page, key: string, name: string, args: Record<string, unknown>): Promise<unknown> {
	const res = await page.request.post('/mcp', {
		headers: { Authorization: `Bearer ${key}`, Accept: 'application/json, text/event-stream' },
		data: { jsonrpc: '2.0', id: ++rpcId, method: 'tools/call', params: { name, arguments: args } },
	})
	expect(res.ok()).toBe(true)
	const { result } = McpReply.parse(await res.json())
	return JSON.parse(result.content[0].text)
}

// Calls an MCP tool and returns the story id it answered with
async function mcp(page: Page, key: string, name: string, args: Record<string, unknown>): Promise<string> {
	return z.object({ id: z.string() }).parse(await mcpResult(page, key, name, args)).id
}

const McpReply = z.object({ result: z.object({ content: z.array(z.object({ text: z.string() })).nonempty() }) })
const SavedStory = z.object({ title: z.string(), description: z.string(), state: z.string(), proofUrl: z.string().nullable() })

async function setPublic(page: Page): Promise<void> {
	await page.getByRole('button', { name: /^Sharing/ }).click()
	const toggle = page.getByRole('dialog', { name: 'Sharing' }).getByRole('switch', { name: 'Public project' })
	const saved = page.waitForResponse(r => r.request().method() === 'POST' && (r.request().postData() ?? '').includes('setPublic'))
	await toggle.click()
	await saved
	await page.keyboard.press('Escape')
}

async function signedOutPage(browser: Browser) {
	const context = await browser.newContext({ baseURL: test.info().project.use.baseURL })
	return { page: await context.newPage(), close: () => context.close() }
}

test.describe('Live board', () => {
	test('a change on one board, or from an agent over MCP, shows on every open board without a reload', async ({
		page,
		browser,
	}) => {
		await signupFreshUser(page)
		const projectId = await createProject(page, `Live board ${Date.now()}`)
		await waitForHydration(page)
		await setPublic(page)
		const key = await createApiKey(page)

		const other = await page.context().newPage()
		const guest = await signedOutPage(browser)
		try {
			await openBoard(page, projectId)
			await openBoard(other, projectId)
			await openBoard(guest.page, projectId)

			await addStory(page, 'Typed on the first board')
			await expect(story(other, 'Typed on the first board')).toBeVisible({ timeout: 5_000 })
			await expect(story(guest.page, 'Typed on the first board')).toBeVisible({ timeout: 5_000 })

			const storyId = await mcp(page, key, 'create_story', { projectId, title: 'Filed by an agent', state: 'started' })
			for (const board of [page, other, guest.page]) {
				await expect(story(board, 'Filed by an agent')).toBeVisible({ timeout: 5_000 })
			}
			// A public viewer learns an agent is on it, never the owner's key name
			await expect(story(page, 'Filed by an agent').getByTestId('started-by')).toContainText('live e2e')
			await expect(story(guest.page, 'Filed by an agent').getByTestId('started-by')).toContainText('agent')
			await expect(guest.page.getByText('live e2e')).toHaveCount(0)

			await mcp(page, key, 'update_story', { projectId, storyId, title: 'Renamed by an agent', state: 'finished' })
			for (const board of [page, other, guest.page]) {
				await expect(story(board, 'Renamed by an agent')).toBeVisible({ timeout: 5_000 })
			}

			await mcp(page, key, 'update_story', { projectId, storyId, proofUrl: 'https://github.com/acme/web/pull/7' })
			for (const board of [page, other, guest.page]) {
				await expect(story(board, 'Renamed by an agent').locator('a[href="https://github.com/acme/web/pull/7"]')).toBeVisible({
					timeout: 5_000,
				})
			}

			await mcp(page, key, 'update_story', { projectId, storyId, blockedReason: 'Waiting on bank keys' })
			for (const board of [page, other, guest.page]) {
				await expect(story(board, 'Renamed by an agent').getByTitle('Waiting on bank keys')).toHaveText('Blocked', {
					timeout: 5_000,
				})
			}

			for (const board of [page, other, guest.page]) await expectNotReloaded(board)
		} finally {
			await other.close()
			await guest.close()
		}
	})

	test('an agent finishing the story updates the open card and its history, and the field being typed in keeps its text', async ({
		page,
	}) => {
		await signupFreshUser(page)
		const projectId = await createProject(page, `Live edit ${Date.now()}`)
		await waitForHydration(page)
		const key = await createApiKey(page)
		const storyId = await mcp(page, key, 'create_story', { projectId, title: 'Checkout copy', state: 'started' })
		await openBoard(page, projectId)

		const card = story(page, 'Checkout copy')
		await card.getByText('Checkout copy', { exact: true }).click()
		const titleField = card.getByLabel('Story title')
		await titleField.fill('Checkout copy v2')
		const titleSaved = boardActionSaved(page, 'update')
		await titleField.blur()
		await titleSaved
		const edited = story(page, 'Checkout copy v2')
		await edited.getByRole('button', { name: 'History' }).click()
		await edited.getByText('Click to add a description...').click()
		const description = edited.getByPlaceholder('Add a description... (Markdown supported)')
		await description.fill('Typed while the agent worked')

		await mcp(page, key, 'update_story', {
			projectId,
			storyId,
			state: 'finished',
			proofUrl: 'https://github.com/acme/web/pull/8',
		})
		await expect(edited.getByRole('button', { name: 'Deliver story' })).toBeVisible({ timeout: 5_000 })
		// The open card follows the agent's change, while the field being typed in keeps its text and focus
		await expect(edited.getByRole('combobox', { name: 'State' })).toHaveText('Finished')
		await expect(edited.getByRole('textbox', { name: 'Proof' })).toHaveValue('https://github.com/acme/web/pull/8')
		await expect(description).toHaveValue('Typed while the agent worked')
		await expect(description).toBeFocused()
		const history = edited.getByRole('region', { name: 'History' })
		await expect(history.getByRole('listitem').filter({ hasText: 'live e2e finished this' })).toBeVisible()
		await expect(history.getByRole('listitem').filter({ hasText: 'live e2e added a proof link' })).toBeVisible()

		const done = boardActionSaved(page, 'update')
		await description.blur()
		await done
		await expect(history.getByRole('listitem').first()).toContainText('You added a description')
		await expectNotReloaded(page)
		const saved = SavedStory.parse(await mcpResult(page, key, 'get_story', { projectId, storyId }))
		expect(saved).toEqual({
			title: 'Checkout copy v2',
			description: 'Typed while the agent worked',
			state: 'finished',
			proofUrl: 'https://github.com/acme/web/pull/8',
		})
	})

	test('a hidden tab waits, then reloads once when shown', async ({ page }) => {
		await signupFreshUser(page)
		const projectId = await createProject(page, `Hidden tab ${Date.now()}`)
		await waitForHydration(page)
		const key = await createApiKey(page)
		await openBoard(page, projectId)

		const setHidden = (hidden: boolean) =>
			page.evaluate(value => {
				Object.defineProperty(document, 'hidden', { value, configurable: true })
				Object.defineProperty(document, 'visibilityState', { value: value ? 'hidden' : 'visible', configurable: true })
				document.dispatchEvent(new Event('visibilitychange'))
			}, hidden)
		let reloads = 0
		page.on('request', r => {
			if (r.method() === 'GET' && r.url().includes('.data')) reloads++
		})

		await setHidden(true)
		await mcp(page, key, 'create_story', { projectId, title: 'Filed while hidden' })
		await mcp(page, key, 'create_story', { projectId, title: 'Also filed while hidden' })
		await page.waitForTimeout(1_500)
		expect(reloads).toBe(0)

		await setHidden(false)
		await expect(story(page, 'Filed while hidden')).toBeVisible({ timeout: 5_000 })
		await expect(story(page, 'Also filed while hidden')).toBeVisible()
		await page.waitForTimeout(1_000)
		expect(reloads).toBe(1)
		await expectNotReloaded(page)
	})

	test('the live socket is refused for a private board you do not own', async ({ page, browser }) => {
		await signupFreshUser(page)
		const projectId = await createProject(page, `Private live ${Date.now()}`)

		const guest = await signedOutPage(browser)
		try {
			await guest.page.goto('/')
			const opened = await guest.page.evaluate(
				path =>
					new Promise<boolean>(resolve => {
						const ws = new WebSocket(new URL(path, location.href.replace(/^http/, 'ws')))
						ws.onopen = () => {
							ws.close()
							resolve(true)
						}
						ws.onerror = () => resolve(false)
					}),
				`/tracker/${projectId}/live`,
			)
			expect(opened).toBe(false)
		} finally {
			await guest.close()
		}
	})
})
