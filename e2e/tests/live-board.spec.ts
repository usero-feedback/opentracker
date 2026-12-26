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
	patchBoards,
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

async function signedOutPage(browser: Browser, { isPatching = false } = {}) {
	const context = await browser.newContext({ baseURL: test.info().project.use.baseURL })
	if (isPatching) await patchBoards(context)
	return { page: await context.newPage(), close: () => context.close() }
}

interface Loads {
	/** The stories each /changed asked for */
	changed: string[][]
	full: number
	descriptions: number
}

// What a board asks the server for from here on
function watchLoads(page: Page, projectId: string): Loads {
	const loads: Loads = { changed: [], full: 0, descriptions: 0 }
	page.on('request', request => {
		const { pathname, searchParams } = new URL(request.url())
		if (request.method() !== 'GET') return
		if (pathname === `/tracker/${projectId}/changed.data`) loads.changed.push(searchParams.getAll('id'))
		if (pathname === `/tracker/${projectId}.data`) loads.full++
		if (pathname === `/tracker/${projectId}/descriptions`) loads.descriptions++
	})
	return loads
}

// Long enough for anything still owed to be asked for
const settle = (page: Page) => page.waitForTimeout(1_200)

// A live socket whose messages can be lost and whose line can be cut
async function shakySocket(page: Page) {
	const line = { isLosing: false, isDown: false, lost: 0, cut: () => {} }
	await page.routeWebSocket(/\/live$/, ws => {
		if (line.isDown) return void ws.close()
		const server = ws.connectToServer()
		server.onMessage(message => {
			if (line.isLosing && message !== 'pong') line.lost++
			else ws.send(message)
		})
		line.cut = () => {
			void server.close()
			void ws.close()
		}
	})
	return line
}

// A save from somewhere else that has no MCP tool
async function saveElsewhere(page: Page, projectId: string, save: Record<string, unknown>): Promise<void> {
	const saved = await page.request.post(`/tracker/${projectId}`, { form: { json: JSON.stringify(save) } })
	expect(saved.ok()).toBe(true)
}

async function setHidden(page: Page, hidden: boolean): Promise<void> {
	await page.evaluate(value => {
		Object.defineProperty(document, 'hidden', { value, configurable: true })
		Object.defineProperty(document, 'visibilityState', { value: value ? 'hidden' : 'visible', configurable: true })
		document.dispatchEvent(new Event('visibilitychange'))
	}, hidden)
}

// The same whether a board loads everything again or only the stories that changed: app/live/patching.ts
const liveBoard = (isPatching: boolean) => () => {
	test.beforeEach(async ({ context }) => {
		if (isPatching) await patchBoards(context)
	})

	// Nothing on a board that reloads in full would show it if the numbers stopped working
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
		const guest = await signedOutPage(browser, { isPatching })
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
}

test.describe('Live board', liveBoard(false))
test.describe('Live board, patched', liveBoard(true))

test('a board never asks for what changed alone while that is turned off', async ({ page }) => {
	await signupFreshUser(page)
	const projectId = await createProject(page, `Not patched ${Date.now()}`)
	const key = await createApiKey(page)
	await openBoard(page, projectId)
	const loads = watchLoads(page, projectId)
	await mcp(page, key, 'create_story', { projectId, title: 'Filed elsewhere' })
	await expect(story(page, 'Filed elsewhere')).toBeVisible({ timeout: 5_000 })
	await settle(page)
	expect(loads).toMatchObject({ changed: [], full: 1 })
})

test.describe('A patched board', () => {
	const setup = async (page: Page, name: string) => {
		await patchBoards(page.context())
		await signupFreshUser(page)
		const projectId = await createProject(page, `${name} ${Date.now()}`)
		return { projectId, key: await createApiKey(page) }
	}

	test('asks for only the story someone else changed, with its description, and shows it', async ({ page }) => {
		const { projectId, key } = await setup(page, 'One story')
		await mcp(page, key, 'create_story', { projectId, title: 'Left alone' })
		const id = await mcp(page, key, 'create_story', { projectId, title: 'Before', description: 'Old words' })
		await openBoard(page, projectId)
		await settle(page)
		const loads = watchLoads(page, projectId)

		await mcp(page, key, 'update_story', { projectId, storyId: id, title: 'After', description: 'New words', state: 'started' })
		await expect(page.locator('[data-column="current-column"]').getByRole('button', { name: 'Story: After' })).toBeVisible({
			timeout: 5_000,
		})
		await expect(story(page, 'Before')).toHaveCount(0)
		await expect(story(page, 'Left alone')).toBeVisible()
		await settle(page)
		expect(loads).toEqual({ changed: [[id]], full: 0, descriptions: 0 })
		await story(page, 'After').click(ON_TITLE)
		await expect(page.getByText('New words')).toBeVisible()
		expect(loads.descriptions).toBe(0)
		await expectNotReloaded(page)
	})

	test('loads in full once a lost message shows as a gap, and has both changes', async ({ page }) => {
		const { projectId, key } = await setup(page, 'Lost message')
		const line = await shakySocket(page)
		await openBoard(page, projectId)
		const loads = watchLoads(page, projectId)
		line.isLosing = true
		await mcp(page, key, 'create_story', { projectId, title: 'Never heard of' })
		await expect.poll(() => line.lost).toBe(1)
		line.isLosing = false
		await settle(page)
		await expect(story(page, 'Never heard of')).toHaveCount(0)

		await mcp(page, key, 'create_story', { projectId, title: 'Heard of' })
		await expect(story(page, 'Heard of')).toBeVisible({ timeout: 5_000 })
		await expect(story(page, 'Never heard of')).toBeVisible()
		await settle(page)
		expect(loads).toMatchObject({ changed: [], full: 1 })
	})

	test('loads in full when its socket comes back, then goes on with single stories', async ({ page }) => {
		const { projectId, key } = await setup(page, 'Reconnect')
		const line = await shakySocket(page)
		await openBoard(page, projectId)
		const loads = watchLoads(page, projectId)
		line.isDown = true
		line.cut()
		await mcp(page, key, 'create_story', { projectId, title: 'While it was down' })
		line.isDown = false
		await expect(story(page, 'While it was down')).toBeVisible({ timeout: 15_000 })
		await settle(page)
		expect(loads.changed).toEqual([])
		expect(loads.full).toBeGreaterThan(0)

		const { full } = loads
		const id = await mcp(page, key, 'create_story', { projectId, title: 'Once it was back' })
		await expect(story(page, 'Once it was back')).toBeVisible({ timeout: 5_000 })
		await settle(page)
		expect(loads).toMatchObject({ changed: [[id]], full })
	})

	const failures: Array<[string, (route: Route) => Promise<void>]> = [
		['a server error', route => route.fulfill({ status: 500, body: 'No' })],
		['a missing page, as from an older server', route => route.fulfill({ status: 404, body: 'Not found' })],
		['no answer', route => route.abort()],
		['a page of HTML', route => route.fulfill({ status: 200, contentType: 'text/html', body: '<!DOCTYPE html><p>Sign in' })],
		[
			'an answer about no story',
			async route => {
				const url = new URL(route.request().url())
				url.searchParams.delete('id')
				await route.fulfill({ response: await route.fetch({ url: url.href }) })
			},
		],
	]
	for (const [what, answer] of failures)
		test(`loads in full when asking what changed gets ${what}`, async ({ page }) => {
			const { projectId, key } = await setup(page, 'Failed')
			await openBoard(page, projectId)
			const loads = watchLoads(page, projectId)
			await page.route(/\/changed\.data/, answer)
			const id = await mcp(page, key, 'create_story', { projectId, title: 'Shown anyway' })
			await expect(story(page, 'Shown anyway')).toBeVisible({ timeout: 10_000 })
			await settle(page)
			expect(loads).toMatchObject({ changed: [[id]], full: 1 })
			await expect(page.locator('li[data-state="open"]')).toHaveCount(0)
		})

	test('says so when the open story is deleted elsewhere', async ({ page }) => {
		const { projectId, key } = await setup(page, 'Deleted')
		const id = await mcp(page, key, 'create_story', { projectId, title: 'Going' })
		await openBoard(page, projectId)
		await story(page, 'Going').click(ON_TITLE)
		await expect(page.getByText('No comments yet')).toBeVisible()
		const loads = watchLoads(page, projectId)
		await saveElsewhere(page, projectId, { type: 'delete', storyId: id })
		await expect(page.getByText('TR-1 was deleted or moved to another project.')).toBeVisible({ timeout: 5_000 })
		await expect(story(page, 'Going')).toHaveCount(0)
		expect(loads.full).toBe(1)
	})

	test('follows a story that is closed, reopened, accepted and taken back', async ({ page }) => {
		const { projectId, key } = await setup(page, 'There and back')
		const id = await mcp(page, key, 'create_story', {
			projectId,
			title: 'Traveller',
			type: 'feature',
			points: 2,
			state: 'started',
		})
		await openBoard(page, projectId)
		const loads = watchLoads(page, projectId)
		const done = page.getByRole('button', { name: /^Done/ }).first()
		const inColumn = (column: string) =>
			page.locator(`[data-column="${column}-column"]`).getByRole('button', { name: 'Story: Traveller' })
		const set = (state: string) => mcp(page, key, 'update_story', { projectId, storyId: id, state })

		await set('closed')
		await expect(story(page, 'Traveller')).toHaveCount(0, { timeout: 5_000 })
		await set('unscheduled')
		await expect(inColumn('icebox')).toBeVisible({ timeout: 5_000 })
		await set('accepted')
		await expect(inColumn('icebox')).toHaveCount(0, { timeout: 5_000 })
		await expect(done).toContainText('1')
		await settle(page)
		expect(loads).toMatchObject({ changed: [[id], [id], [id]], full: 0 })

		// Velocity and Done stop counting it, so this is more than one story
		await set('started')
		await expect(inColumn('current')).toBeVisible({ timeout: 5_000 })
		await expect(done).not.toContainText('1')
		await settle(page)
		expect(loads).toMatchObject({ changed: [[id], [id], [id]], full: 1 })
	})

	test('asks once, for everything it heard while hidden', async ({ page }) => {
		const { projectId, key } = await setup(page, 'Hidden')
		await openBoard(page, projectId)
		const loads = watchLoads(page, projectId)
		await setHidden(page, true)
		const first = await mcp(page, key, 'create_story', { projectId, title: 'First while hidden' })
		const second = await mcp(page, key, 'create_story', { projectId, title: 'Second while hidden' })
		await settle(page)
		expect(loads).toMatchObject({ changed: [], full: 0 })
		await setHidden(page, false)
		await expect(story(page, 'First while hidden')).toBeVisible({ timeout: 5_000 })
		await expect(story(page, 'Second while hidden')).toBeVisible()
		await settle(page)
		expect(loads).toMatchObject({ changed: [[first, second]], full: 0 })
	})

	test('waits for a drag to end, whether it is cancelled or dropped', async ({ page }) => {
		const { projectId, key } = await setup(page, 'Dragging')
		for (const title of ['Upper', 'Lower']) await mcp(page, key, 'create_story', { projectId, title })
		await openBoard(page, projectId)
		const loads = watchLoads(page, projectId)
		const said = page.locator('[id^="DndLiveRegion"]')
		const pickUp = async () => {
			await story(page, 'Upper').focus()
			await page.keyboard.press('Shift')
			await page.keyboard.press('Space')
			await expect(said).toHaveText('Picked up Upper.')
		}

		await pickUp()
		const first = await mcp(page, key, 'create_story', { projectId, title: 'During the first drag' })
		await settle(page)
		expect(loads).toMatchObject({ changed: [], full: 0 })
		await page.keyboard.press('Escape')
		await expect(story(page, 'During the first drag')).toBeVisible({ timeout: 5_000 })
		expect(loads).toMatchObject({ changed: [[first]], full: 0 })

		await pickUp()
		await page.keyboard.press('ArrowDown')
		await mcp(page, key, 'create_story', { projectId, title: 'During the second drag' })
		await settle(page)
		expect(loads).toMatchObject({ changed: [[first]], full: 0 })
		const saved = boardActionSaved(page, 'reorder')
		await page.keyboard.press('Space')
		await saved
		await expect(story(page, 'During the second drag')).toBeVisible({ timeout: 5_000 })
		// Your own save still loads everything
		await expect.poll(() => loads.full).toBeGreaterThan(0)
		await settle(page)
		const titles = page.locator('[data-column="icebox-column"] [data-story-number]').getByRole('button', { name: /^Story: / })
		const order = await titles.evaluateAll(cards => cards.map(card => card.getAttribute('aria-label')))
		expect(order.indexOf('Story: Lower')).toBeLessThan(order.indexOf('Story: Upper'))
	})

	test('keeps a draft that is not saved, and shows what someone else saved under it', async ({ page }) => {
		const { projectId, key } = await setup(page, 'Draft')
		const id = await mcp(page, key, 'create_story', { projectId, title: 'Shared', description: 'As it was' })
		await openBoard(page, projectId)
		await story(page, 'Shared').click(ON_TITLE)
		await page.getByRole('button', { name: 'Edit description' }).click()
		const description = page.getByRole('textbox', { name: 'Description' })
		await description.fill('Mine, not saved')
		const loads = watchLoads(page, projectId)
		await mcp(page, key, 'update_story', { projectId, storyId: id, title: 'Renamed under it' })
		await expect(page.getByLabel('Story title')).toHaveValue('Renamed under it', { timeout: 5_000 })
		await expect(description).toHaveValue('Mine, not saved')
		await expect(description).toBeFocused()

		await mcp(page, key, 'update_story', { projectId, storyId: id, description: 'Theirs, saved' })
		await expect(page.getByRole('group', { name: 'Description draft' })).toContainText('Theirs, saved', { timeout: 5_000 })
		await expect(description).toHaveValue('Mine, not saved')
		expect(loads).toMatchObject({ changed: [[id], [id]], full: 0 })
	})

	// As every open tab is once patching is turned off: the full load then lands whatever the person is in the middle of
	const refuseWhenReleased = async (page: Page) => {
		const asked = Promise.withResolvers<void>()
		const held = Promise.withResolvers<void>()
		await page.route(/\/changed\.data/, async route => {
			asked.resolve()
			await held.promise
			await route.fulfill({ status: 404, body: 'Not found' })
		})
		return { asked: asked.promise, release: held.resolve }
	}

	test('goes on with a mouse drag when it is refused in the middle of it', async ({ page }) => {
		const { projectId, key } = await setup(page, 'Refused drag')
		for (const title of ['Upper', 'Middle', 'Lower']) await mcp(page, key, 'create_story', { projectId, title })
		await openBoard(page, projectId)
		const loads = watchLoads(page, projectId)
		const refusal = await refuseWhenReleased(page)
		await mcp(page, key, 'create_story', { projectId, title: 'From elsewhere' })
		await refusal.asked

		const [from, to] = await Promise.all([story(page, 'Upper').boundingBox(), story(page, 'Lower').boundingBox()])
		if (!from || !to) throw new Error('No card to drag')
		await page.mouse.move(from.x + 20, from.y + from.height / 2)
		await page.mouse.down()
		await page.mouse.move(from.x + 20, from.y + from.height / 2 + 12, { steps: 3 })
		await page.mouse.move(to.x + to.width / 2, to.y + to.height * 0.8, { steps: 10 })
		const said = page.locator('[id^="DndLiveRegion"]')
		await expect(said).toContainText('Lower')
		refusal.release()
		await expect(story(page, 'From elsewhere')).toBeVisible({ timeout: 5_000 })
		expect(loads.full).toBe(1)
		// Still held: nothing has been dropped or saved
		await expect(said).not.toContainText(/cancelled|dropped/i)
		await page.mouse.move(to.x + to.width / 2, to.y + to.height * 0.8 + 1)
		const saved = boardActionSaved(page, 'reorder')
		await page.mouse.up()
		await saved
		await settle(page)
		const cards = page.locator('[data-column="icebox-column"] [data-story-number]').getByRole('button', { name: /^Story: / })
		const order = await cards.evaluateAll(all => all.map(card => card.getAttribute('aria-label')))
		expect(order).toEqual(['Story: Middle', 'Story: Lower', 'Story: Upper', 'Story: From elsewhere'])
	})

	test('keeps a draft that is not saved when it is refused', async ({ page }) => {
		const { projectId, key } = await setup(page, 'Refused draft')
		const id = await mcp(page, key, 'create_story', { projectId, title: 'Shared', description: 'As it was' })
		await openBoard(page, projectId)
		await story(page, 'Shared').click(ON_TITLE)
		await page.getByRole('button', { name: 'Edit description' }).click()
		const description = page.getByRole('textbox', { name: 'Description' })
		const loads = watchLoads(page, projectId)
		const refusal = await refuseWhenReleased(page)
		await description.fill('Mine, not')
		await mcp(page, key, 'update_story', { projectId, storyId: id, title: 'Renamed', description: 'Theirs, saved' })
		await refusal.asked
		await description.press('End')
		await page.keyboard.type(' saved')
		refusal.release()
		await expect(page.getByLabel('Story title')).toHaveValue('Renamed', { timeout: 5_000 })
		await expect(description).toHaveValue('Mine, not saved')
		await expect(description).toBeFocused()
		await expect(page.getByRole('group', { name: 'Description draft' })).toContainText('Theirs, saved')
		await settle(page)
		expect(loads).toMatchObject({ changed: [[id]], full: 1 })

		// And it can still be saved over theirs, which the server then has
		const saved = boardActionSaved(page, 'update')
		await page.getByRole('group', { name: 'Description draft' }).getByRole('button', { name: 'Save draft' }).click()
		await saved
		const now = SavedStory.parse(await mcpResult(page, key, 'get_story', { projectId, storyId: id }))
		expect(now).toMatchObject({ title: 'Renamed', description: 'Mine, not saved' })
		await expect(page.getByRole('group', { name: 'Description draft' })).toHaveCount(0)
	})

	test('loads in full when Back rebuilds the page from what the browser stored', async ({ page }) => {
		const { projectId, key } = await setup(page, 'Back')
		await openBoard(page, projectId)
		const loads = watchLoads(page, projectId)
		await settle(page)
		// Opened by its address it is new, so there is nothing to load
		expect(loads.full).toBe(0)

		await page.goto('/profile')
		await mcp(page, key, 'create_story', { projectId, title: 'While away' })
		await page.goBack()
		await waitForHydration(page)
		const stored = await page.evaluate(() =>
			performance
				.getEntriesByType('navigation')
				.map(entry => (entry instanceof PerformanceNavigationTiming ? [entry.type, entry.transferSize] : [])),
		)
		expect(stored, 'the browser used its stored page').toEqual([['back_forward', 0]])
		await expect(story(page, 'While away')).toBeVisible({ timeout: 5_000 })
		await settle(page)
		expect(loads).toMatchObject({ changed: [], full: 1 })
	})

	test('shows a visitor only what changed, without a name in it', async ({ page, browser }) => {
		const { projectId, key } = await setup(page, 'Visitor')
		await page.goto(`/tracker/${projectId}`)
		await waitForHydration(page)
		await setPublic(page)
		const guest = await signedOutPage(browser, { isPatching: true })
		try {
			await openBoard(guest.page, projectId)
			const loads = watchLoads(guest.page, projectId)
			const answered = guest.page.waitForResponse(r => r.url().includes('/changed.data'))
			const id = await mcp(page, key, 'create_story', { projectId, title: 'In the open', state: 'started' })
			await expect(story(guest.page, 'In the open').getByTestId('started-by')).toContainText('agent', { timeout: 5_000 })
			const answer = await (await answered).text()
			expect(answer).toContain('In the open')
			expect(answer).not.toMatch(/Claude Code|test\.leantracker\.app/)
			await settle(guest.page)
			expect(loads).toMatchObject({ changed: [[id]], full: 0 })
		} finally {
			await guest.close()
		}
	})

	test('loads the board when Epics opens, so their progress has the changes', async ({ page }) => {
		const { projectId, key } = await setup(page, 'Epics')
		await mcp(page, key, 'create_epic', { projectId, name: 'Launch' })
		const id = await mcp(page, key, 'create_story', { projectId, title: 'Part of it', labels: ['Launch'] })
		await openBoard(page, projectId)
		const loads = watchLoads(page, projectId)
		await mcp(page, key, 'update_story', { projectId, storyId: id, state: 'started' })
		await expect(page.locator('[data-column="current-column"]').getByRole('button', { name: 'Story: Part of it' })).toBeVisible({
			timeout: 5_000,
		})
		expect(loads).toMatchObject({ changed: [[id]], full: 0 })
		const openView = (name: RegExp) => page.getByRole('button', { name }).filter({ visible: true }).first().click()
		await openView(/^Epics/)
		await expect(page.getByRole('listitem', { name: 'Launch', exact: true })).toContainText('1 in progress')
		expect(loads.full).toBe(1)
		// That one was loaded in full, so it has nothing to catch up on
		await openView(/^Board/)
		await openView(/^Epics/)
		await settle(page)
		expect(loads.full).toBe(1)
	})

	test('loads in full after 15 minutes, which puts a wrong board right and reports it without a word of what it says', async ({
		page,
	}) => {
		const { projectId, key } = await setup(page, 'Clock')
		await page.clock.install()
		await openBoard(page, projectId)
		const loads = watchLoads(page, projectId)
		await page.route(/\/changed\.data/, async route => {
			const response = await route.fetch()
			await route.fulfill({ response, body: (await response.text()).replaceAll('Right title', 'Wrong title') })
		})
		await mcp(page, key, 'create_story', { projectId, title: 'Right title' })
		await expect(story(page, 'Wrong title')).toBeVisible({ timeout: 5_000 })
		expect(loads.full).toBe(0)

		const reported = page.waitForResponse(r => r.url().endsWith(`/tracker/${projectId}/drift`))
		await page.clock.fastForward('15:00')
		await expect(story(page, 'Right title')).toBeVisible({ timeout: 5_000 })
		await expect(story(page, 'Wrong title')).toHaveCount(0)
		expect(loads.full).toBe(1)
		await page.clock.fastForward('00:11')
		const report = await reported
		expect(report.status()).toBe(204)
		const sent = report.request().postData() ?? ''
		expect(sent).toContain('{"fields":["story.title"],"changed":1,"extra":0,"missing":0}')
		expect(sent).not.toMatch(/(Right|Wrong) title/)
	})

	test('loads in full when the iteration ends', async ({ page }) => {
		const { projectId, key } = await setup(page, 'Rollover')
		await mcp(page, key, 'create_story', { projectId, title: 'Still here' })
		await page.clock.install()
		await openBoard(page, projectId)
		// The time a load takes, but not 15 minutes: only the date changes
		await page.clock.setSystemTime(new Date(Date.now() + 8 * 24 * 60 * 60 * 1000))
		const loads = watchLoads(page, projectId)
		await page.clock.runFor(31_000)
		await expect.poll(() => loads.full, { timeout: 5_000 }).toBe(1)
		await expect(story(page, 'Still here')).toBeVisible()
	})
})
