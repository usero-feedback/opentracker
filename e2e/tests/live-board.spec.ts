import { test, expect, type Browser, type Locator, type Page, type Request, type Route } from '@playwright/test'
import { UNSAFE_decodeViaTurboStream as decode } from 'react-router'
import { z } from 'zod'
import {
	boardActionSaved,
	createProject,
	errorToast,
	isBoardLoad,
	isCommentsLoad,
	ON_TITLE,
	signupFreshUser,
	waitForHydration,
} from '../utils/fixtures'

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
	await page.getByRole('button', { name: 'Create a key and copy the command' }).click()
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

const isActionRequest = (request: Request, type: string): boolean =>
	request.method() === 'POST' && (request.postData() ?? '').includes(`%22type%22%3A%22${type}%22`)

async function interceptAction(page: Page, type: string, handler: (route: Route) => Promise<void>): Promise<void> {
	await page.route(/\.data/, route => (isActionRequest(route.request(), type) ? handler(route) : route.fallback()))
}

// The board connects to a socket that never says anything, so it only learns of changes from its own loads
async function muteLiveSocket(page: Page): Promise<void> {
	await page.routeWebSocket(/\/live$/, () => {})
}

async function signedOutPage(browser: Browser) {
	const context = await browser.newContext({ baseURL: test.info().project.use.baseURL })
	return { page: await context.newPage(), close: () => context.close() }
}

test.describe('Live board', () => {
	// Boards still reload in full, so nothing on screen would show it if the numbers stopped working
	test('every change has the next number and names its stories, and /changed answers with those alone', async ({ page }) => {
		await signupFreshUser(page)
		const projectId = await createProject(page, `Numbered ${Date.now()}`)
		const key = await createApiKey(page)
		const Changed = z.object({ type: z.literal('changed'), n: z.number(), stories: z.array(z.string()) })
		const heard: Array<z.infer<typeof Changed>> = []
		page.on('websocket', ws =>
			ws.on('framereceived', ({ payload }) => {
				if (ws.url().endsWith('/live') && payload !== 'pong') heard.push(Changed.parse(JSON.parse(String(payload))))
			}),
		)
		await openBoard(page, projectId)
		const first = await mcp(page, key, 'create_story', { projectId, title: 'The first' })
		const second = await mcp(page, key, 'create_story', { projectId, title: 'The second' })
		await expect.poll(() => heard.map(({ stories }) => stories), { timeout: 5_000 }).toEqual([[first], [second]])
		expect(heard[1].n).toBe(heard[0].n + 1)

		const route = 'routes/tracker.$projectId_.changed'
		const query = new URLSearchParams({ id: second, _routes: route })
		const answer = await page.request.get(`/tracker/${projectId}/changed.data?${query}`)
		expect(answer.status()).toBe(200)
		expect(answer.headers()['cache-control']).toBe('no-store')
		const { body } = new Response(new Uint8Array(await answer.body()))
		if (!body) throw new Error('No answer')
		const { value } = await decode(body, globalThis)
		const Story = z.object({ id: z.string(), title: z.string(), createdAt: z.date() })
		const { data } = z.object({ [route]: z.object({ data: z.object({ iceboxStories: z.array(Story) }) }) }).parse(value)[route]
		expect(data.iceboxStories).toMatchObject([{ id: second, title: 'The second' }])
	})

	test('a change on one board, or from an agent over MCP, shows on every open board without a reload', async ({
		page,
		browser,
	}) => {
		const { email } = await signupFreshUser(page)
		const person = email.slice(0, email.indexOf('@'))
		const projectId = await createProject(page, `Live board ${Date.now()}`)
		await waitForHydration(page)
		await setPublic(page)
		const key = await createApiKey(page)

		const other = await page.context().newPage()
		const guest = await signedOutPage(browser)
		const sentToGuest: Promise<string>[] = []
		guest.page.on('response', r => {
			if (r.url().includes('.data')) sentToGuest.push(r.text().catch(() => ''))
		})
		guest.page.on('websocket', ws => ws.on('framereceived', f => sentToGuest.push(Promise.resolve(String(f.payload)))))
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
			// A public viewer learns an agent is on it, never whose or the key's name
			await expect(story(page, 'Filed by an agent').getByTestId('started-by')).toContainText(`${person} · Claude Code`)
			await expect(story(guest.page, 'Filed by an agent').getByTestId('started-by')).toContainText('agent')
			// Nor in the live updates' data, or in a page loaded afresh
			const fresh = await guest.page.request.get(`/tracker/${projectId}`)
			const updates = (await Promise.all(sentToGuest)).filter(text => text.includes('Filed by an agent'))
			expect(updates.length).toBeGreaterThan(0)
			for (const text of [await fresh.text(), ...(await Promise.all(sentToGuest))]) {
				expect(text).not.toContain(person)
				// The page's own data is JSON inside a script, so its quotes are escaped
				expect(text).not.toMatch(/"Claude Code\\?"/)
			}
			await expect(guest.page.getByText('Claude Code')).toHaveCount(0)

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
		await expect(history.getByRole('listitem').filter({ hasText: 'Claude Code finished this' })).toBeVisible()
		await expect(history.getByRole('listitem').filter({ hasText: 'Claude Code added a proof link' })).toBeVisible()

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

	test('an agent’s change that lands while a card is opening still shows', async ({ page }) => {
		await signupFreshUser(page)
		const projectId = await createProject(page, `Opening a card ${Date.now()}`)
		await waitForHydration(page)
		const key = await createApiKey(page)
		await mcp(page, key, 'create_story', { projectId, title: 'Opened card' })
		await openBoard(page, projectId)

		// Hold the comments until the change has been announced
		const held = Promise.withResolvers<void>()
		await page.route(/\/comments\.data/, async route => {
			await held.promise
			await route.continue()
		})
		const opening = page.waitForRequest(isCommentsLoad)
		await story(page, 'Opened card').click(ON_TITLE)
		await opening
		const reloading = page.waitForRequest(isBoardLoad, { timeout: 10_000 })
		await mcp(page, key, 'create_story', { projectId, title: 'Filed while opening' })
		await page.waitForTimeout(150)
		held.resolve()
		// The reload must go out by itself; how fast a busy machine answers it is not what this is about
		await reloading
		await expect(story(page, 'Filed while opening')).toBeVisible({ timeout: 15_000 })
		await expect(page.getByText('No comments yet')).toBeVisible()
	})

	test('a board served from this machine stays live while the machine is offline', async ({ page }) => {
		await signupFreshUser(page)
		const projectId = await createProject(page, `No internet ${Date.now()}`)
		await waitForHydration(page)
		const key = await createApiKey(page)
		await page.addInitScript(() => Object.defineProperty(navigator, 'onLine', { value: false }))
		await openBoard(page, projectId)
		await mcp(page, key, 'create_story', { projectId, title: 'Filed without internet' })
		await expect(story(page, 'Filed without internet')).toBeVisible({ timeout: 5_000 })
	})

	test('opening a card while a save reloads the board does not lose the reload', async ({ page }) => {
		await signupFreshUser(page)
		const projectId = await createProject(page, `Reloading ${Date.now()}`)
		await waitForHydration(page)
		const key = await createApiKey(page)
		await mcp(page, key, 'create_story', { projectId, title: 'Saved card', type: 'chore', state: 'unstarted' })
		await mcp(page, key, 'create_story', { projectId, title: 'Opened card', type: 'chore', state: 'unstarted' })
		await muteLiveSocket(page)
		await page.goto(`/tracker/${projectId}`)
		await waitForHydration(page)

		await page.route(/\.data/, async route => {
			if (isBoardLoad(route.request())) await new Promise(resolve => setTimeout(resolve, 1_000))
			await route.continue()
		})
		const reloading = page.waitForRequest(r => r.method() === 'GET' && r.url().includes('.data'))
		await story(page, 'Saved card').getByRole('button', { name: 'Start story' }).click()
		await reloading
		await story(page, 'Opened card').click(ON_TITLE)
		await expect(page.getByText('No comments yet')).toBeVisible()
		// With the socket muted, only the save's own reload can bring the new state
		await expect(story(page, 'Saved card').getByRole('button', { name: 'Finish story' })).toBeVisible()
		await page.waitForTimeout(500)
		await expect(story(page, 'Saved card').getByRole('button', { name: 'Finish story' })).toBeVisible()
	})

	test('a refused save (409) says why once, and the board shows what the server has', async ({ page }) => {
		await signupFreshUser(page)
		const projectId = await createProject(page, `Refused ${Date.now()}`)
		await waitForHydration(page)
		const key = await createApiKey(page)
		const storyId = await mcp(page, key, 'create_story', { projectId, title: 'Tasks', description: '- [ ] alpha\n- [ ] beta' })
		await muteLiveSocket(page)
		await page.goto(`/tracker/${projectId}`)
		await waitForHydration(page)
		await story(page, 'Tasks').click(ON_TITLE)
		await expect(page.getByText('No comments yet')).toBeVisible()

		// The muted board never hears of this, so its tick is for a line that is gone
		await mcp(page, key, 'update_story', { projectId, storyId, description: '- [ ] alpha, reworded\n- [ ] beta' })
		const refused = page.waitForResponse(r => isActionRequest(r.request(), 'toggleTask'))
		const box = page.locator('.prose input[type=checkbox]').first()
		await box.click()
		expect((await refused).status()).toBe(409)
		await expect(errorToast(page, 'That task has changed. Showing the latest version.')).toHaveCount(1)
		await expect(page.locator('.prose').getByText('alpha, reworded')).toBeVisible()
		await expect(box).not.toBeChecked()
	})

	test('a save that never reaches the server says so and rolls back, keeping the board', async ({ page }) => {
		await signupFreshUser(page)
		const projectId = await createProject(page, `Unreachable ${Date.now()}`)
		await waitForHydration(page)
		const key = await createApiKey(page)
		await mcp(page, key, 'create_story', { projectId, title: 'Offline start', type: 'chore', state: 'unstarted' })
		await openBoard(page, projectId)

		await interceptAction(page, 'transition', route => route.abort())
		const card = story(page, 'Offline start')
		await card.getByRole('button', { name: 'Start story' }).click()
		await expect(errorToast(page, 'Not saved')).toHaveCount(1)
		await expect(card.getByRole('button', { name: 'Start story' })).toBeEnabled()
		await expectNotReloaded(page)
	})

	test('comments that fail to load say so and keep the board', async ({ page }) => {
		await signupFreshUser(page)
		const projectId = await createProject(page, `No comments ${Date.now()}`)
		await waitForHydration(page)
		const key = await createApiKey(page)
		await mcp(page, key, 'create_story', { projectId, title: 'Opened offline' })
		await openBoard(page, projectId)
		await page.route(/\/comments\.data/, route => route.abort())
		await story(page, 'Opened offline').click(ON_TITLE)
		await expect(errorToast(page, 'Something went wrong')).toHaveCount(1)
		await expect(page.getByRole('button', { name: 'Collapse story' })).toBeVisible()
		await expectNotReloaded(page)
	})

	test('an open story shows comments as they arrive, and what you are typing stays put', async ({ page }) => {
		await signupFreshUser(page)
		const projectId = await createProject(page, `Comments ${Date.now()}`)
		await waitForHydration(page)
		const key = await createApiKey(page)
		for (let i = 1; i <= 6; i++) await mcp(page, key, 'create_story', { projectId, title: `Below ${i}` })
		const storyId = await mcp(page, key, 'create_story', { projectId, title: 'Discussed', state: 'started' })
		await openBoard(page, projectId)
		await story(page, 'Discussed').click(ON_TITLE)
		await expect(page.getByText('No comments yet')).toBeVisible()
		const top = async (field: Locator) => Math.round((await field.boundingBox())?.y ?? NaN)

		// Typing a comment: new ones go in above it
		const box = page.getByRole('textbox', { name: 'New comment' })
		await box.click()
		await box.fill('My own thought')
		await box.scrollIntoViewIfNeeded()
		const boxTop = await top(box)
		const long = 'A long answer.\n\n'.repeat(12)
		await mcp(page, key, 'add_comment', { projectId, storyId, content: 'On it now' })
		await expect(page.getByLabel('Comments').getByText('On it now')).toBeAttached({ timeout: 5_000 })
		await mcp(page, key, 'add_comment', { projectId, storyId, content: long })
		await expect(page.getByLabel('Comments').getByText('A long answer.')).toHaveCount(12, { timeout: 5_000 })
		await expect(box).toHaveValue('My own thought')
		await expect(box).toBeFocused()
		await page.waitForTimeout(300)
		expect(Math.abs((await top(box)) - boxTop)).toBeLessThanOrEqual(1)

		// Typing the description: the card's own header grows above it
		await page.getByRole('button', { name: 'Edit description' }).click()
		const description = page.getByRole('textbox', { name: 'Description' })
		await description.fill('Half a sentence')
		const descriptionTop = await top(description)
		await mcp(page, key, 'update_story', { projectId, storyId, blockedReason: 'Waiting on bank keys' })
		await expect(page.getByText('Waiting on bank keys').first()).toBeVisible({ timeout: 5_000 })
		await page.waitForTimeout(300)
		expect(Math.abs((await top(description)) - descriptionTop)).toBeLessThanOrEqual(1)
		await expect(description).toHaveValue('Half a sentence')
		await expectNotReloaded(page)
	})

	test('new comments that fail to load are asked for again, but not from a hidden tab or a closed story', async ({ page }) => {
		test.setTimeout(60_000)
		await signupFreshUser(page)
		const projectId = await createProject(page, `Flaky comments ${Date.now()}`)
		await waitForHydration(page)
		const key = await createApiKey(page)
		const storyId = await mcp(page, key, 'create_story', { projectId, title: 'Discussed', state: 'started' })
		await openBoard(page, projectId)
		await story(page, 'Discussed').click(ON_TITLE)
		await expect(page.getByText('No comments yet')).toBeVisible()

		let tries = 0
		await page.route(/\/comments\.data/, route => {
			tries++
			return route.abort()
		})
		await mcp(page, key, 'add_comment', { projectId, storyId, content: 'Worth the wait' })
		await expect.poll(() => tries, { timeout: 10_000 }).toBeGreaterThan(1)

		const setHidden = (hidden: boolean) =>
			page.evaluate(value => {
				Object.defineProperty(document, 'hidden', { value, configurable: true })
				document.dispatchEvent(new Event('visibilitychange'))
			}, hidden)
		const quiet = async () => {
			await page.waitForTimeout(500)
			const before = tries
			await page.waitForTimeout(5_000)
			expect(tries).toBe(before)
		}
		await setHidden(true)
		await quiet()
		await setHidden(false)
		const whenShown = tries
		await expect.poll(() => tries, { timeout: 10_000 }).toBeGreaterThan(whenShown)
		await page.getByRole('button', { name: 'Collapse story' }).click()
		await quiet()

		await page.unrouteAll()
		await story(page, 'Discussed').click(ON_TITLE)
		await expect(page.getByText('Worth the wait')).toBeVisible()
	})

	test('titles whose add fails go back in the row, one at a time', async ({ page }) => {
		await signupFreshUser(page)
		await createProject(page, `Unsaved titles ${Date.now()}`)
		await waitForHydration(page)
		const held = Promise.withResolvers<void>()
		await interceptAction(page, 'create', async route => {
			await held.promise
			await route.abort()
		})
		const row = page.getByRole('textbox', { name: 'Add a story to Current' })
		for (const title of ['First idea', 'Second idea']) {
			await row.fill(title)
			await row.press('Enter')
		}
		await row.fill('Still typing')
		held.resolve()
		await expect(errorToast(page, 'Not saved')).toHaveCount(1)
		await expect(story(page, 'First idea')).toHaveCount(0)
		await expect(row).toHaveValue('Still typing')

		await page.unrouteAll()
		for (const title of ['Still typing', 'First idea', 'Second idea']) {
			await expect(row).toHaveValue(title)
			await row.press('Enter')
			await expect(story(page, title)).toBeVisible()
		}
		await expect(row).toHaveValue('')
	})

	test('a story added to a folded iteration does not scroll into view when it unfolds', async ({ page }) => {
		await signupFreshUser(page)
		const projectId = await createProject(page, `Folded ${Date.now()}`)
		await waitForHydration(page)
		const key = await createApiKey(page)
		for (let i = 1; i <= 25; i++) {
			await mcp(page, key, 'create_story', { projectId, title: `Chore ${i}`, type: 'chore', state: 'unstarted' })
		}
		await openBoard(page, projectId)
		const header = page.locator('[data-column="current-column"]').getByRole('button', { name: /- Current/ })
		await header.click()
		const row = page.getByRole('textbox', { name: 'Add a story to Current' })
		const created = boardActionSaved(page, 'create')
		await row.fill('Added while folded')
		await row.press('Enter')
		await created
		await header.click()
		await expect(story(page, 'Added while folded')).toBeAttached()
		// The next change to the board is when a leftover scroll would fire
		await mcp(page, key, 'create_story', { projectId, title: 'Later change' })
		await expect(story(page, 'Later change')).toBeVisible()
		await page.waitForTimeout(300)
		await expect(story(page, 'Added while folded')).not.toBeInViewport()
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
