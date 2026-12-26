import { test, expect, type Locator, type Page } from '@playwright/test'
import { z } from 'zod'
import { boardActionSaved, createProject, isBoardLoad, patchBoards, signupFreshUser, waitForHydration } from '../utils/fixtures'

// Regressions from the multi-user stress run (docs/pm/tasks/realtime-stress.md)

const story = (page: Page, title: string): Locator => page.getByRole('button', { name: `Story: ${title}`, exact: true })

async function openBoard(page: Page, projectId: string): Promise<void> {
	const socket = page.waitForEvent('websocket', ws => ws.url().endsWith(`/tracker/${projectId}/live`))
	await page.goto(`/tracker/${projectId}`)
	await waitForHydration(page)
	await socket
	await page.waitForTimeout(500)
}

async function createApiKey(page: Page): Promise<string> {
	await page.goto('/profile')
	await waitForHydration(page)
	await page.getByRole('button', { name: 'Create a key and copy the command' }).click()
	const command = page.getByLabel('Command to connect Claude Code')
	await expect(command).toContainText('Bearer lt_')
	return z.string().parse(/Bearer (lt_[\w-]+)/.exec((await command.textContent()) ?? '')?.[1])
}

const McpReply = z.object({ result: z.object({ content: z.array(z.object({ text: z.string() })).nonempty() }) })
let rpcId = 0
async function mcp(page: Page, key: string, name: string, args: Record<string, unknown>): Promise<unknown> {
	const res = await page.request.post('/mcp', {
		headers: { Authorization: `Bearer ${key}`, Accept: 'application/json, text/event-stream' },
		data: { jsonrpc: '2.0', id: ++rpcId, method: 'tools/call', params: { name, arguments: args } },
	})
	expect(res.ok()).toBe(true)
	return JSON.parse(McpReply.parse(await res.json()).result.content[0].text)
}
const Id = z.object({ id: z.string() })
const Saved = z.object({
	title: z.string(),
	description: z.string(),
	state: z.string(),
	proofUrl: z.string().nullable(),
	comments: z.array(z.object({ content: z.string() })),
})

async function setup(page: Page, name: string): Promise<{ projectId: string; key: string }> {
	await signupFreshUser(page)
	const projectId = await createProject(page, `${name} ${Date.now()}`)
	await waitForHydration(page)
	return { projectId, key: await createApiKey(page) }
}

// The same whether a board loads everything again or only the stories that changed: app/live/patching.ts
const realtime = (isPatching: boolean) => () => {
	test.beforeEach(async ({ context }) => {
		if (isPatching) await patchBoards(context)
	})

	test('a title being typed survives an agent finishing the story, which moves it to another iteration', async ({ page }) => {
		const { projectId, key } = await setup(page, 'Typing')
		// Velocity 10: five 2-point stories fill this iteration, so the target starts in the next one
		for (let i = 1; i <= 5; i++)
			await mcp(page, key, 'create_story', { projectId, title: `Filler ${i}`, state: 'unstarted', points: 2 })
		const { id } = Id.parse(await mcp(page, key, 'create_story', { projectId, title: 'Target', state: 'unstarted', points: 8 }))
		await openBoard(page, projectId)

		await story(page, 'Target').click()
		const title = page.getByLabel('Story title')
		await title.click()
		await page.keyboard.press('End')
		await page.keyboard.type(' typed')
		await mcp(page, key, 'update_story', {
			projectId,
			storyId: id,
			state: 'finished',
			proofUrl: 'https://github.com/acme/web/pull/9',
		})
		await mcp(page, key, 'add_comment', { projectId, storyId: id, content: 'Done by the agent' })
		await expect(page.getByRole('button', { name: 'Deliver story' })).toBeVisible({ timeout: 5_000 })

		await expect(title).toHaveValue('Target typed')
		await expect(title).toBeFocused()
		const saved = boardActionSaved(page, 'update')
		await page.keyboard.type('!')
		await title.blur()
		await saved
		const result = Saved.parse(await mcp(page, key, 'get_story', { projectId, storyId: id }))
		expect(result.title).toBe('Target typed!')
		expect(result.state).toBe('finished')
		expect(result.proofUrl).toBe('https://github.com/acme/web/pull/9')
		expect(result.comments.map(c => c.content)).toContain('Done by the agent')
	})

	test('saving a description edit keeps task ticks another board saved meanwhile', async ({ page }) => {
		const { projectId, key } = await setup(page, 'Ticks')
		const description = '- [ ] alpha\n- [ ] beta\n- [ ] gamma'
		const { id } = Id.parse(await mcp(page, key, 'create_story', { projectId, title: 'Tasks', state: 'unstarted', description }))
		const other = await page.context().newPage()
		try {
			await openBoard(page, projectId)
			await openBoard(other, projectId)
			await story(page, 'Tasks').click()
			await page.getByLabel('Edit description').click()
			const editor = page.getByPlaceholder('Add a description... (Markdown supported)')
			await editor.click()
			await page.keyboard.press('ControlOrMeta+End')
			await page.keyboard.type('\nNotes from the first board')

			await story(other, 'Tasks').click()
			const ticked = boardActionSaved(other, 'toggleTask')
			await other.locator('.prose input[type=checkbox]').first().click()
			await ticked

			const saved = boardActionSaved(page, 'update')
			await editor.blur()
			await saved
			const result = Saved.parse(await mcp(page, key, 'get_story', { projectId, storyId: id }))
			expect(result.description).toBe('- [x] alpha\n- [ ] beta\n- [ ] gamma\nNotes from the first board')
			await expect(other.locator('.prose input[type=checkbox]').first()).toBeChecked({ timeout: 5_000 })
		} finally {
			await other.close()
		}
	})

	test('a board that comes back online catches up at once, without waiting out its reconnect backoff', async ({ page }) => {
		const { projectId, key } = await setup(page, 'Offline')
		await page.addInitScript(() => {
			const Native = window.WebSocket
			const sockets: WebSocket[] = []
			Object.assign(window, { liveSockets: sockets })
			window.WebSocket = class extends Native {
				constructor(url: string | URL, protocols?: string | string[]) {
					super(url, protocols)
					if (String(url).endsWith('/live')) sockets.push(this)
				}
			}
		})
		await openBoard(page, projectId)

		await page.context().setOffline(true)
		// Offline emulation leaves an open socket alone; drop it as a real network loss would
		await page.evaluate(() => {
			const sockets: unknown = Reflect.get(window, 'liveSockets')
			if (Array.isArray(sockets)) for (const ws of sockets) if (ws instanceof WebSocket) ws.close()
		})
		await mcp(page, key, 'create_story', { projectId, title: 'Filed while offline', state: 'unstarted' })
		await page.waitForTimeout(8_000)
		await page.context().setOffline(false)
		await expect(story(page, 'Filed while offline')).toBeVisible({ timeout: 3_000 })
	})

	test('a change that arrives offline over a socket still open waits, then shows once back online', async ({
		page,
		browserName,
	}) => {
		test.skip(browserName !== 'chromium', 'Only Chromium keeps the socket open through offline emulation')
		const { projectId, key } = await setup(page, 'Open socket')
		await openBoard(page, projectId)
		await page.context().setOffline(true)
		await mcp(page, key, 'create_story', { projectId, title: 'Heard while offline', state: 'unstarted' })
		await page.waitForTimeout(1_500)
		await expect(page.getByRole('textbox', { name: 'Add a story to Current' })).toBeVisible()
		await page.context().setOffline(false)
		await expect(story(page, 'Heard while offline')).toBeVisible({ timeout: 3_000 })
	})

	test('a board that fails to reload stays on screen, history included, and catches up by itself', async ({ page }) => {
		const { projectId, key } = await setup(page, 'Flaky')
		await mcp(page, key, 'create_story', { projectId, title: 'Already here', state: 'unstarted' })
		await openBoard(page, projectId)
		await story(page, 'Already here').click()
		await page.getByRole('button', { name: 'History' }).click()
		await expect(page.getByText('created this')).toBeVisible()

		// First a dropped connection, then a server error, both with the browser online
		let failed = 0
		await page.route(/\.data/, route => {
			if (route.request().method() !== 'GET') return route.fallback()
			failed++
			return failed % 2 === 1 ? route.abort() : route.fulfill({ status: 503, body: 'Service unavailable' })
		})
		await mcp(page, key, 'create_story', { projectId, title: 'Filed on a bad day', state: 'unstarted' })
		await expect.poll(() => failed, { timeout: 10_000 }).toBeGreaterThan(3)
		await expect(story(page, 'Already here')).toBeVisible()
		await expect(page.getByText('created this')).toBeVisible()
		await expect(page.locator('li[data-state="open"]')).toHaveCount(0)

		await page.unrouteAll({ behavior: 'ignoreErrors' })
		await expect(story(page, 'Filed on a bad day')).toBeVisible({ timeout: 15_000 })
	})

	test('a board made private while a visitor is offline closes when they are back', async ({ page, browser, browserName }) => {
		test.skip(browserName !== 'chromium', 'Only Chromium keeps the socket open through offline emulation')
		const { projectId } = await setup(page, 'Revoked')
		await openBoard(page, projectId)
		const setPublic = async (to: boolean) => {
			await page.getByRole('button', { name: /^Sharing/ }).click()
			const toggle = page.getByRole('dialog', { name: 'Sharing' }).getByRole('switch', { name: 'Public project' })
			const saved = boardActionSaved(page, 'setPublic')
			await toggle.click()
			await saved
			await expect(toggle).toHaveAttribute('aria-checked', String(to))
			await page.keyboard.press('Escape')
		}
		await setPublic(true)
		const context = await browser.newContext({ baseURL: test.info().project.use.baseURL })
		if (isPatching) await patchBoards(context)
		try {
			const guest = await context.newPage()
			await openBoard(guest, projectId)
			await context.setOffline(true)
			await setPublic(false)
			await guest.waitForTimeout(2_000)
			expect(new URL(guest.url()).pathname).toBe(`/tracker/${projectId}`)
			await context.setOffline(false)
			await guest.waitForURL(/\/login/, { timeout: 10_000 })
		} finally {
			await context.close()
		}
	})

	test('opening a card loads its comments without reloading the board', async ({ page }) => {
		const { projectId, key } = await setup(page, 'Comments')
		const { id } = Id.parse(await mcp(page, key, 'create_story', { projectId, title: 'Has a comment', state: 'unstarted' }))
		await mcp(page, key, 'add_comment', { projectId, storyId: id, content: 'First note' })
		await openBoard(page, projectId)
		let reloads = 0
		page.on('request', r => {
			// The root loader (session) may revalidate; the board's own loader must not
			if (isBoardLoad(r)) reloads++
		})
		await story(page, 'Has a comment').click()
		await expect(page.getByText('First note')).toBeVisible()
		await page.waitForTimeout(1_000)
		expect(reloads).toBe(0)
	})
}

test.describe('Realtime with several boards and agents', realtime(false))
test.describe('Realtime with several boards and agents, patched', realtime(true))
