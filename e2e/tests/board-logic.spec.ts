import { test, expect, type Locator, type Page, type Request, type Route } from '@playwright/test'
import { z } from 'zod'
import {
	boardActionSaved as saved,
	createProject,
	isBoardLoad,
	mcp,
	ON_TITLE,
	signupFreshUser,
	waitForHydration,
} from '../utils/fixtures'

type Column = 'current-column' | 'icebox-column'

const story = (page: Page, title: string): Locator => page.getByRole('button', { name: `Story: ${title}` })
const column = (page: Page, id: Column): Locator => page.locator(`[data-column="${id}"]`)

// Story titles in a column, top to bottom
async function titles(page: Page, id: Column): Promise<string[]> {
	const labels = await column(page, id)
		.locator('[aria-label^="Story: "]')
		.evaluateAll(cards => cards.map(card => card.getAttribute('aria-label') ?? ''))
	return labels.map(label => label.replace(/^Story: /, ''))
}

async function expectColumn(page: Page, id: Column, expected: string[]) {
	await expect.poll(() => titles(page, id)).toEqual(expected)
}

async function addStory(page: Page, title: string, points?: '1' | '2' | '4' | '8') {
	await page.locator('[aria-label="Add story to Icebox"]:visible').first().click()
	const dialog = page.getByRole('dialog', { name: 'Add Story' })
	await dialog.locator('#title').fill(title)
	if (points) {
		await dialog.getByRole('combobox').filter({ hasText: 'Unestimated' }).click()
		await page.getByRole('option', { name: points, exact: true }).click()
	}
	const done = saved(page, 'create')
	await dialog.getByRole('button', { name: 'Add to Icebox' }).click()
	await done
	await expect(dialog).toBeHidden()
	await expect(story(page, title)).toBeVisible()
}

async function transition(page: Page, title: string, action: string) {
	// An unestimated feature shows 1 2 4 8 until it has points, as in Tracker
	const estimate = story(page, title).getByRole('button', { name: 'Estimate 1 point' })
	if (action === 'Start' && (await estimate.isVisible())) {
		const estimated = saved(page, 'update')
		await estimate.click()
		await estimated
		await expect(estimate).toBeHidden()
	}
	const button = story(page, title).getByRole('button', { name: `${action} story` })
	const done = saved(page, 'transition')
	await button.click()
	await done
	await expect(button).toBeHidden()
}

// Drags a card by its handle onto a point of the target: the top or bottom quarter of a card, or the middle of a column
async function drag(page: Page, from: Locator, to: Locator, where: 'top' | 'bottom' | 'middle' = 'middle', wait = true) {
	// A trial hover waits out the slide from the last drop; measured mid-slide, the pointer lands on the wrong card
	await from.hover({ trial: true })
	const handle = await from.locator('> div').first().boundingBox()
	const target = await to.boundingBox()
	if (!handle || !target) throw new Error('no bounding box for drag')
	const sx = handle.x + 20
	const sy = handle.y + handle.height / 2
	const tx = target.x + target.width / 2
	const ty = target.y + target.height * (where === 'top' ? 0.2 : where === 'bottom' ? 0.8 : 0.5)
	await page.mouse.move(sx, sy)
	await page.mouse.down()
	await page.mouse.move(sx, sy + 12, { steps: 3 })
	await page.mouse.move(tx, ty, { steps: 15 })
	await page.mouse.move(tx, ty + 1)
	const done = wait ? saved(page, 'reorder') : Promise.resolve()
	await page.mouse.up()
	await done
}

async function reload(page: Page) {
	await page.reload()
	await waitForHydration(page)
}

async function createApiKey(page: Page): Promise<string> {
	const back = page.url()
	await page.goto('/profile')
	await waitForHydration(page)
	await page.getByRole('button', { name: 'Create a key and copy the command' }).click()
	const command = page.getByLabel('Command to connect Claude Code')
	await expect(command).toContainText('Bearer lt_')
	const key = z.string().parse(/Bearer (lt_[\w-]+)/.exec((await command.textContent()) ?? '')?.[1])
	await page.goto(back)
	return key
}

const McpReply = z.object({ result: z.object({ content: z.array(z.object({ text: z.string() })).nonempty() }) })

// Files a story through the MCP and returns its id
async function mcpStoryId(page: Page, key: string, args: Record<string, unknown>): Promise<string> {
	const res = await page.request.post('/mcp', {
		headers: { Authorization: `Bearer ${key}`, Accept: 'application/json, text/event-stream' },
		data: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'create_story', arguments: args } },
	})
	expect(res.ok()).toBe(true)
	const text = McpReply.parse(await res.json()).result.content[0].text
	return z.object({ id: z.string() }).parse(JSON.parse(text)).id
}

// What a screen reader hears about a move
const said = (page: Page): Locator => page.locator('[id^="DndLiveRegion"]')

async function pickUp(page: Page, title: string) {
	await story(page, title).focus()
	// A key, as Tab would be, so the board knows the keyboard got here
	await page.keyboard.press('Shift')
	await page.keyboard.press('Space')
	await expect(said(page)).toHaveText(`Picked up ${title}.`)
	await page.waitForTimeout(50)
}

test.describe('Board logic', () => {
	test.beforeEach(async ({ page }) => {
		await signupFreshUser(page)
		await createProject(page, `Board Logic ${Date.now()}`)
		await waitForHydration(page)
	})

	test('To backlog moves icebox stories to the top of the backlog, by keyboard and on a phone', async ({ page }) => {
		for (const title of ['A', 'B', 'C', 'D']) await addStory(page, title)
		await transition(page, 'D', 'Start')
		const plan = (title: string) => story(page, title).getByRole('button', { name: 'To backlog' })

		// Focus goes on to the next card, so Enter plans one after another
		await plan('A').focus()
		let moved = saved(page, 'reorder')
		await page.keyboard.press('Enter')
		await moved
		await expectColumn(page, 'current-column', ['D', 'A'])
		await expect(plan('B')).toBeFocused()
		await expect(plan('A')).toHaveCount(0)
		await expect(story(page, 'A').getByRole('group', { name: 'Estimate' })).toBeVisible()

		await page.setViewportSize({ width: 390, height: 844 })
		moved = saved(page, 'reorder')
		await plan('B').click()
		await moved
		await expect(page.getByRole('button', { name: 'Current / Backlog 3' })).toBeVisible()
		await expectColumn(page, 'icebox-column', ['C'])

		await reload(page)
		await expectColumn(page, 'current-column', ['D', 'B', 'A'])
	})

	test('Start on an icebox story moves it to Current and the sidebar counts agree', async ({ page }) => {
		for (const title of ['A', 'B', 'C']) await addStory(page, title)
		await transition(page, 'B', 'Start')
		await reload(page)
		await expectColumn(page, 'current-column', ['B'])
		await expectColumn(page, 'icebox-column', ['A', 'C'])
		// Board holds both columns, so it shows no count of its own
		await expect(page.getByRole('button', { name: /^Board/ })).toHaveText('Board')
		await expect(page.getByRole('button', { name: /^Icebox/ })).toHaveText(/Icebox\s*2/)
	})

	test('a drop on the top card of the other column lands on top, and persists', async ({ page }) => {
		for (const title of ['P1', 'P2', 'P3', 'P4']) await addStory(page, title)
		await drag(page, story(page, 'P1'), column(page, 'current-column'))
		await expectColumn(page, 'current-column', ['P1'])

		await drag(page, story(page, 'P2'), story(page, 'P1'), 'top')
		await expectColumn(page, 'current-column', ['P2', 'P1'])

		await drag(page, story(page, 'P1'), story(page, 'P3'), 'top')
		await expectColumn(page, 'icebox-column', ['P1', 'P3', 'P4'])

		await reload(page)
		await expectColumn(page, 'current-column', ['P2'])
		await expectColumn(page, 'icebox-column', ['P1', 'P3', 'P4'])
	})

	test('work in progress stays above unstarted stories in Current, which reorder freely below it', async ({ page }) => {
		for (const title of ['A', 'B', 'C']) await addStory(page, title)
		await drag(page, story(page, 'A'), column(page, 'current-column'))
		await transition(page, 'B', 'Start')
		await expectColumn(page, 'current-column', ['B', 'A'])

		// As in Pivotal, an unstarted story dropped above a started one lands just below it
		await drag(page, story(page, 'A'), story(page, 'B'), 'top', false)
		await expectColumn(page, 'current-column', ['B', 'A'])
		// Nothing is saved, so let the card's drop animation settle before the next drag measures it
		await page.waitForTimeout(500)

		await drag(page, story(page, 'C'), story(page, 'A'), 'top')
		await expectColumn(page, 'current-column', ['B', 'C', 'A'])
		await drag(page, story(page, 'A'), story(page, 'C'), 'top')
		await expectColumn(page, 'current-column', ['B', 'A', 'C'])

		await reload(page)
		await expectColumn(page, 'current-column', ['B', 'A', 'C'])
	})

	test('drags follow the board order where older positions put an unstarted story above work in progress', async ({ page }) => {
		const boardUrl = page.url()
		const projectId = new URL(boardUrl).pathname.split('/').pop() ?? ''
		const key = await createApiKey(page)
		const ids = new Map<string, string>()
		for (const [title, state] of [
			['W1', 'started'],
			['U1', 'unstarted'],
			['U2', 'unstarted'],
			['W2', 'started'],
		] as const)
			ids.set(title, await mcpStoryId(page, key, { projectId, title, state, type: 'chore' }))
		// Seed the stored positions an older board can have: U1 above W1, W2 above everything
		for (const [title, order] of [
			['W1', 10],
			['U1', 5],
			['U2', 20],
			['W2', 3],
		] as const) {
			const json = JSON.stringify({ type: 'reorder', storyId: ids.get(title), order, column: 'current' })
			expect((await page.request.post(boardUrl, { multipart: { json } })).ok()).toBe(true)
		}
		await page.goto(boardUrl)
		await waitForHydration(page)
		await expectColumn(page, 'current-column', ['W2', 'W1', 'U1', 'U2'])

		await drag(page, story(page, 'U2'), story(page, 'U1'), 'top')
		await expectColumn(page, 'current-column', ['W2', 'W1', 'U2', 'U1'])
		await page.waitForTimeout(500)
		await drag(page, story(page, 'W2'), story(page, 'W1'), 'bottom')
		await expectColumn(page, 'current-column', ['W1', 'W2', 'U2', 'U1'])

		await reload(page)
		await expectColumn(page, 'current-column', ['W1', 'W2', 'U2', 'U1'])
	})

	test('the keyboard reorders stories and moves them between columns', async ({ page }) => {
		for (const title of ['A', 'B', 'C']) await addStory(page, title)
		const drop = async (key: 'Space' | 'Enter') => {
			const done = saved(page, 'reorder')
			await page.keyboard.press(key)
			await done
		}

		await pickUp(page, 'C')
		await page.keyboard.press('ArrowUp')
		await expect(said(page)).toHaveText('Next to B in Icebox.')
		await page.keyboard.press('ArrowUp')
		await page.keyboard.press('ArrowUp')
		await expect(said(page)).toHaveText('Next to A in Icebox.')
		await drop('Space')
		await expectColumn(page, 'icebox-column', ['C', 'A', 'B'])
		await expect(story(page, 'C')).toBeFocused()
		await page.waitForTimeout(300)

		// Enter drops too, and opens nothing
		await pickUp(page, 'C')
		await page.keyboard.press('ArrowDown')
		await expect(said(page)).toHaveText('Next to A in Icebox.')
		await drop('Enter')
		await expectColumn(page, 'icebox-column', ['A', 'C', 'B'])
		await expect(page.getByRole('button', { name: 'Collapse story' })).toHaveCount(0)

		// Across to the empty column, then above and below the card there
		await pickUp(page, 'C')
		await page.keyboard.press('ArrowLeft')
		await expect(said(page)).toHaveText('At the end of Current / Backlog.')
		await drop('Space')
		await expectColumn(page, 'current-column', ['C'])
		await expect(story(page, 'C')).toBeFocused()
		await pickUp(page, 'A')
		await page.keyboard.press('ArrowLeft')
		await expect(said(page)).toHaveText('Next to C in Current / Backlog.')
		await drop('Space')
		await expectColumn(page, 'current-column', ['A', 'C'])
		await pickUp(page, 'B')
		await page.keyboard.press('ArrowLeft')
		await page.keyboard.press('ArrowDown')
		await page.keyboard.press('ArrowDown')
		await expect(said(page)).toHaveText('At the end of Current / Backlog.')
		await drop('Space')
		await expectColumn(page, 'current-column', ['A', 'C', 'B'])

		// Esc puts it back, and leaves an open story open
		await story(page, 'C').focus()
		await page.keyboard.press('Enter')
		await expect(page.getByRole('button', { name: 'Collapse story' })).toBeVisible()
		await pickUp(page, 'A')
		await page.keyboard.press('ArrowDown')
		await expect(said(page)).toHaveText('Next to C in Current / Backlog.')
		await page.keyboard.press('Escape')
		await expect(said(page)).toHaveText('Moving A was cancelled.')
		await expect(page.getByRole('button', { name: 'Collapse story' })).toBeVisible()
		await expect(story(page, 'A')).toBeFocused()

		await reload(page)
		await expectColumn(page, 'current-column', ['A', 'C', 'B'])
		await expectColumn(page, 'icebox-column', [])
	})

	test('going to the mouse or a field puts a picked up story back, and loses nothing typed', async ({ page }) => {
		for (const title of ['A', 'B', 'C']) await addStory(page, title)
		let reorders = 0
		page.on('request', r => {
			if (r.method() === 'POST' && (r.postData() ?? '').includes('reorder')) reorders++
		})
		const closeButton = page.getByRole('button', { name: 'Collapse story' })
		const search = page.getByRole('textbox', { name: 'Search stories' })

		// Closed with the mouse, a Space is meant to scroll
		await story(page, 'A').click(ON_TITLE)
		await closeButton.click()
		await expect(closeButton).toHaveCount(0)
		await page.keyboard.press('Space')
		await page.waitForTimeout(200)
		await expect(said(page)).toHaveText('')
		await story(page, 'B').click(ON_TITLE)
		await expect(story(page, 'B').getByLabel('Story title')).toBeVisible()
		await page.keyboard.press('Space')
		await page.waitForTimeout(200)
		await expect(said(page)).toHaveText('')

		// Closed with Esc, it picks the story up
		await page.keyboard.press('Escape')
		await expect(story(page, 'B')).toBeFocused()
		await page.keyboard.press('Space')
		await expect(said(page)).toHaveText('Picked up B.')
		await page.waitForTimeout(50)
		await page.keyboard.press('ArrowDown')
		await expect(said(page)).toHaveText('Next to C in Icebox.')
		await story(page, 'A').click(ON_TITLE)
		await expect(said(page)).toHaveText('Moving B was cancelled.')
		await expect(story(page, 'A').getByLabel('Story title')).toBeVisible()
		await closeButton.click()

		// A click on an empty part of the board counts as the mouse too
		await pickUp(page, 'A')
		await page.locator('[data-column="current-column"]').click()
		await expect(said(page)).toHaveText('Moving A was cancelled.')
		await story(page, 'A').focus()
		await page.keyboard.press('Space')
		await page.waitForTimeout(200)
		await expect(said(page)).toHaveText('Moving A was cancelled.')

		await pickUp(page, 'A')
		await page.keyboard.press('ArrowDown')
		await search.click()
		await page.keyboard.type('a b')
		await expect(search).toHaveValue('a b')
		await expect(search).toBeFocused()
		await search.fill('')

		// Keys that open something take the focus with them
		await pickUp(page, 'A')
		await page.keyboard.press('ArrowDown')
		await page.keyboard.press('a')
		const title = page.getByRole('dialog', { name: 'Add Story' }).locator('#title')
		await expect(title).toBeFocused()
		await page.keyboard.type('New one')
		await expect(title).toHaveValue('New one')
		// Closing gives the focus back to the card that was being moved
		await page.keyboard.press('Escape')
		await expect(story(page, 'A')).toBeFocused()
		await pickUp(page, 'A')
		await page.keyboard.press('ArrowDown')
		await page.keyboard.press('?')
		await expect(page.getByRole('dialog', { name: 'Keyboard shortcuts' })).toBeVisible()
		await expect(said(page)).toHaveText('Moving A was cancelled.')
		await page.keyboard.press('Escape')
		await expect(story(page, 'A')).toBeFocused()
		// Only once: opened from elsewhere, a dialog gives the focus back as ever
		await search.click()
		await search.blur()
		await page.keyboard.press('?')
		await expect(page.getByRole('dialog', { name: 'Keyboard shortcuts' })).toBeVisible()
		await page.keyboard.press('Escape')
		await expect(page.getByRole('dialog', { name: 'Keyboard shortcuts' })).toHaveCount(0)
		await expect(story(page, 'A')).not.toBeFocused()

		expect(reorders).toBe(0)
		await expectColumn(page, 'icebox-column', ['A', 'B', 'C'])
	})

	test.describe('on a slow computer', () => {
		test.skip(({ browserName }) => browserName !== 'chromium', 'only Chromium can slow the processor down')
		test.beforeEach(async ({ page }) => {
			test.setTimeout(120_000)
			const cdp = await page.context().newCDPSession(page)
			await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 })
			// Every card that leaves the page, even for a moment
			await page.evaluate(() => {
				const left: string[] = []
				Object.assign(window, { left })
				const shown = () =>
					[...document.querySelectorAll('[data-column] [aria-label^="Story: "]')].map(
						card => card.getAttribute('aria-label') ?? '',
					)
				let before = shown()
				new MutationObserver(() => {
					const now = shown()
					left.push(...before.filter(card => !now.includes(card)))
					before = now
				}).observe(document.body, { childList: true, subtree: true })
			})
		})
		const cardsThatLeft = (page: Page) => page.evaluate(() => ('left' in window ? window.left : null))

		test('a new story picked up as its save lands stays on the board and in hand', async ({ page }) => {
			for (const title of ['A', 'B', 'C', 'D']) {
				await addStory(page, title)
				await pickUp(page, title)
				await page.waitForTimeout(500)
				await expect(said(page)).toHaveText(`Picked up ${title}.`)
				await page.keyboard.press('Escape')
				await expect(said(page)).toHaveText(`Moving ${title} was cancelled.`)
			}
			expect(await cardsThatLeft(page)).toEqual([])
		})

		test('new stories added in a row, moved or deleted straight away do as told, and one that fails to save goes', async ({
			page,
		}) => {
			const row = page.getByRole('textbox', { name: 'Add a story to the Icebox' })
			const isCreate = (r: Request) => r.method() === 'POST' && (r.postData() ?? '').includes('create')
			const add = async (title: string) => {
				await row.fill(title)
				await row.press('Enter')
			}
			const answered = async (title: string) => {
				const answer = page.waitForResponse(r => isCreate(r.request()))
				await add(title)
				await answer
			}
			for (const title of ['A', 'B', 'C']) await add(title)
			await expect(story(page, 'C').getByRole('button', { name: 'To backlog' })).toBeEnabled()
			await expectColumn(page, 'icebox-column', ['A', 'B', 'C'])
			expect(await cardsThatLeft(page)).toEqual([])

			// Before the board has reloaded with it
			await answered('Moved')
			await pickUp(page, 'Moved')
			await page.keyboard.press('ArrowLeft')
			const moved = saved(page, 'reorder')
			await page.keyboard.press('Space')
			await moved
			await expectColumn(page, 'current-column', ['Moved'])
			expect(await cardsThatLeft(page)).toEqual([])

			// It opens as soon as it has its number
			await add('Deleted')
			await expect(story(page, 'Deleted').getByRole('button', { name: 'To backlog' })).toBeEnabled()
			await story(page, 'Deleted').click(ON_TITLE)
			page.once('dialog', dialog => dialog.accept())
			const deleted = saved(page, 'delete')
			await story(page, 'Deleted').getByRole('button', { name: 'Delete story' }).click()
			await deleted
			await expect(story(page, 'Deleted')).toHaveCount(0)
			await page.waitForTimeout(1000)
			expect(await cardsThatLeft(page)).toEqual(['Story: Deleted'])

			await page.route(/\/tracker\/[^/]+\.data/, route => (isCreate(route.request()) ? route.abort() : route.fallback()))
			await add('Failed')
			await expect(row).toHaveValue('Failed')
			await expect(story(page, 'Failed')).toHaveCount(0)

			await reload(page)
			await expectColumn(page, 'current-column', ['Moved'])
			await expectColumn(page, 'icebox-column', ['A', 'B', 'C'])
		})
	})

	test('a move is announced where it really lands, and says so when it is refused', async ({ page }) => {
		for (const title of ['W', 'U1', 'U2']) {
			await addStory(page, title)
			await pickUp(page, title)
			await page.keyboard.press('ArrowLeft')
			for (let i = 0; i < 3; i++) await page.keyboard.press('ArrowDown')
			// With no pause, as keys queued up on a slow machine
			const done = saved(page, 'reorder')
			await page.keyboard.press('Space')
			await done
			await expect(said(page)).toHaveText(`Dropped ${title} at the end of Current / Backlog.`)
		}
		await transition(page, 'W', 'Start')
		await expectColumn(page, 'current-column', ['W', 'U1', 'U2'])

		// Unstarted stories stay below work in progress
		await pickUp(page, 'U2')
		await page.keyboard.press('ArrowUp')
		await expect(said(page)).toHaveText('Next to U1 in Current / Backlog.')
		await page.keyboard.press('ArrowUp')
		await expect(said(page)).toHaveText('Next to W in Current / Backlog.')
		await page.keyboard.press('Escape')
		await pickUp(page, 'U1')
		await page.keyboard.press('ArrowUp')
		await expect(said(page)).toHaveText('Back where it was.')
		await page.keyboard.press('Escape')

		await page.route(/\/tracker\/[^/]+\.data/, route =>
			(route.request().postData() ?? '').includes('reorder') ? route.abort() : route.fallback(),
		)
		await pickUp(page, 'U2')
		await page.keyboard.press('ArrowUp')
		await page.keyboard.press('Space')
		await expect(page.locator('[aria-live="polite"]').filter({ hasText: 'U2 was not moved.' })).toHaveCount(1)
		await expectColumn(page, 'current-column', ['W', 'U1', 'U2'])
	})

	test('a drop lands where it was made while an agent makes room there, and never jumps', async ({ page }) => {
		test.setTimeout(60_000)
		const projectId = new URL(page.url()).pathname.split('/').pop() ?? ''
		const key = await createApiKey(page)
		const ids = new Map<string, string>()
		for (const title of ['A', 'B', 'C', 'D', 'E', 'N', 'M', 'X', 'Y']) {
			ids.set(title, await mcpStoryId(page, key, { projectId, title, type: 'chore' }))
		}
		const idOf = (title: string) => ids.get(title) ?? ''
		// B, C and D share a spot, as after many moves to one place. Sent the way older tabs send a move
		for (const [title, order] of Object.entries({ A: 0, B: 1, C: 1, D: 1.00000001, E: 5, N: 6, M: 7, X: 8, Y: 9 })) {
			await page.evaluate(
				async ({ url, json }) => {
					const body = new FormData()
					body.set('json', json)
					await fetch(url, { method: 'POST', body })
				},
				{
					url: `/tracker/${projectId}.data`,
					json: JSON.stringify({ type: 'reorder', storyId: idOf(title), order, column: 'icebox' }),
				},
			)
		}
		await page.goto(`/tracker/${projectId}`)
		await waitForHydration(page)
		await expectColumn(page, 'icebox-column', ['A', 'B', 'C', 'D', 'E', 'N', 'M', 'X', 'Y'])
		const agent = (title: string, beforeStoryId: string) =>
			mcp(page, key, 'reorder_story', { projectId, storyId: idOf(title), beforeStoryId: idOf(beforeStoryId) })
		// Every order the column shows from here on
		const watch = () =>
			column(page, 'icebox-column').evaluate(el => {
				const seen: string[] = []
				Object.assign(window, { seen })
				const look = () => {
					const order = [...el.querySelectorAll('[aria-label^="Story: "]')]
						.map(card => (card.getAttribute('aria-label') ?? '').slice(-1))
						.join('')
					if (seen.at(-1) !== order) seen.push(order)
				}
				new MutationObserver(look).observe(el, { childList: true, subtree: true, attributes: true })
			})
		const seen = () => page.evaluate(() => ('seen' in window && Array.isArray(window.seen) ? window.seen.join(' ') : ''))

		// By keyboard: X goes above E, while the agent's N pushes C and D down
		await pickUp(page, 'X')
		for (let i = 0; i < 3; i++) await page.keyboard.press('ArrowUp')
		await expect(said(page)).toHaveText('Next to E in Icebox.')
		await agent('N', 'C')
		let done = saved(page, 'reorder')
		await page.keyboard.press('Space')
		await done
		await expectColumn(page, 'icebox-column', ['A', 'B', 'N', 'C', 'D', 'X', 'E', 'M', 'Y'])

		// By mouse, with the answer held back: the board shows the drop at once and never another order
		await agent('M', 'C')
		await expectColumn(page, 'icebox-column', ['A', 'B', 'N', 'M', 'C', 'D', 'X', 'E', 'Y'])
		await page.route(/\/tracker\/[^/]+\.data/, async route => {
			if (!(route.request().postData() ?? '').includes('reorder')) return route.fallback()
			await new Promise(resolve => setTimeout(resolve, 600))
			await route.continue()
		})
		done = saved(page, 'reorder')
		await drag(page, story(page, 'Y'), story(page, 'C'), 'top', false)
		await watch()
		const landed = ['A', 'B', 'N', 'M', 'Y', 'C', 'D', 'X', 'E']
		expect(await titles(page, 'icebox-column')).toEqual(landed)
		await done
		await page.waitForTimeout(500)
		expect(await seen()).toMatch(/^(ABNMYCDXE)?$/)
		await reload(page)
		await expectColumn(page, 'icebox-column', landed)
	})

	test('an accepted card opens from the keyboard and does not claim to move or to be disabled', async ({ page }) => {
		await addStory(page, 'Shipped')
		for (const action of ['Start', 'Finish', 'Deliver']) await transition(page, 'Shipped', action)
		const accepted = saved(page, 'transition')
		await story(page, 'Shipped').getByRole('button', { name: 'Accept story' }).click()
		await accepted
		await page.getByRole('button', { name: 'Show 1 accepted story' }).click()
		const card = story(page, 'Shipped')
		await expect(card).not.toHaveAttribute('aria-disabled')
		await expect(card).not.toHaveAttribute('aria-roledescription')
		await card.focus()
		await page.keyboard.press('Space')
		await expect(card.getByRole('button', { name: 'Collapse story' })).toBeVisible()
	})

	test("a release's date moves when a story is dragged above it, and with velocity", async ({ page }) => {
		const boardUrl = page.url()
		const projectId = new URL(boardUrl).pathname.split('/').pop() ?? ''
		const key = await createApiKey(page)
		// A new project's first iteration ends six days from today (UTC); the velocity is 10
		const dayFromNow = (days: number) => new Date(Date.now() + days * 24 * 60 * 60 * 1000)
		const shown = (date: Date) => date.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' })
		const [thisWeek, nextWeek] = [dayFromNow(6), dayFromNow(13)]
		const deadline = thisWeek.toISOString().slice(0, 10)
		await mcpStoryId(page, key, { projectId, title: 'A', state: 'unstarted', points: 8 })
		await mcpStoryId(page, key, { projectId, title: 'Launch', state: 'unstarted', type: 'release', deadline })
		await mcpStoryId(page, key, { projectId, title: 'B', state: 'unstarted', points: 8 })
		await page.goto(boardUrl)
		await waitForHydration(page)
		const dates = story(page, 'Launch').getByTestId('release-dates')
		const onTime = `${shown(thisWeek)}due ${shown(thisWeek)}`
		const late = `${shown(nextWeek)}, 7 days latedue ${shown(thisWeek)}`
		await expect(dates).toHaveText(onTime)

		await drag(page, story(page, 'B'), story(page, 'Launch'), 'top')
		await expectColumn(page, 'current-column', ['A', 'B', 'Launch'])
		await expect(dates).toHaveText(late)
		await reload(page)
		await expect(dates).toHaveText(late)

		// Both stories fit in one iteration at 16, and a phone shows it too
		const done = saved(page, 'setVelocity')
		await page.getByTitle(/^Velocity\./).click()
		await page.locator('input[type="number"]').fill('16')
		await page.keyboard.press('Enter')
		await expect(dates).toHaveText(onTime)
		await done
		await page.setViewportSize({ width: 390, height: 844 })
		await expect(dates).toBeVisible()
	})

	test('history says who moved a story and next to which, to visitors by number only', async ({ page, browser }) => {
		await signupFreshUser(page)
		const projectId = await createProject(page, 'Move history')
		for (const title of ['First', 'Second', 'Third']) await addStory(page, title)
		await drag(page, story(page, 'Third'), story(page, 'Second'), 'top')
		await expectColumn(page, 'icebox-column', ['First', 'Third', 'Second'])
		await drag(page, story(page, 'Third'), story(page, 'First'), 'top')
		await expectColumn(page, 'icebox-column', ['Third', 'First', 'Second'])

		const historyOf = async (on: Page) => {
			const card = story(on, 'Third')
			await card.getByText('Third', { exact: true }).click()
			await card.getByRole('button', { name: 'History' }).click()
			return card.getByRole('region', { name: 'History' })
		}
		const history = await historyOf(page)
		const line = history.getByRole('listitem').filter({ hasText: 'moved this' })
		await expect(line).toHaveCount(1)
		await expect(line).toContainText('You moved this up, above TR-1 First')
		await expect(line.getByRole('button', { name: /^Revert/ })).toHaveCount(0)
		await line.getByRole('button', { name: /^You moved this up, above TR-1 First \w/ }).click()
		await expect(line.getByRole('paragraph')).toHaveText('Was below TR-2 Second')

		await mcp(page, await createApiKey(page), 'update_project', { projectId, isPublic: true })
		const guest = await browser.newContext()
		try {
			const visitor = await guest.newPage()
			await visitor.goto(`/tracker/${projectId}`)
			await waitForHydration(visitor)
			const seen = (await historyOf(visitor)).getByRole('listitem').filter({ hasText: 'moved this' })
			await expect(seen).toContainText('Owner moved this up, above TR-1')
			await expect(seen).not.toContainText('First')
		} finally {
			await guest.close()
		}
	})

	test('two quick drags both persist', async ({ page }) => {
		for (const title of ['A', 'B', 'C']) await addStory(page, title)
		let reorders = 0
		const bothSaved = new Promise<void>(resolve =>
			page.on('response', r => {
				if (r.request().method() === 'POST' && (r.request().postData() ?? '').includes('reorder') && ++reorders === 2) resolve()
			}),
		)
		await drag(page, story(page, 'A'), column(page, 'current-column'), 'middle', false)
		await drag(page, story(page, 'B'), story(page, 'A'), 'bottom', false)
		await expectColumn(page, 'current-column', ['A', 'B'])
		await bothSaved
		await expectColumn(page, 'current-column', ['A', 'B'])
		await reload(page)
		await expectColumn(page, 'current-column', ['A', 'B'])
		await expectColumn(page, 'icebox-column', ['C'])
	})

	test('two quick drags of the same card land in the order they were made', async ({ page }) => {
		for (const title of ['A', 'B', 'C']) await addStory(page, title)
		// Hold the first move on its way to the server, as a slow network would
		let held = false
		let reorders = 0
		let firstApplied = () => {}
		const firstReachedServer = new Promise<void>(resolve => (firstApplied = resolve))
		const bothSaved = new Promise<void>(resolve => {
			const settled = (r: Request) => {
				if (r.method() === 'POST' && (r.postData() ?? '').includes('reorder') && ++reorders === 2) resolve()
			}
			page.on('requestfinished', settled)
			page.on('requestfailed', settled)
		})
		await page.route('**/tracker/*', async route => {
			const body = route.request().postData() ?? ''
			if (held || route.request().method() !== 'POST' || !body.includes('reorder')) return route.fallback()
			held = true
			await new Promise(resolve => setTimeout(resolve, 1500))
			const response = await route.fetch()
			firstApplied()
			await route.fulfill({ response }).catch(() => undefined)
		})
		await drag(page, story(page, 'A'), story(page, 'C'), 'bottom', false)
		await expectColumn(page, 'icebox-column', ['B', 'C', 'A'])
		await drag(page, story(page, 'A'), story(page, 'B'), 'top', false)
		await expectColumn(page, 'icebox-column', ['A', 'B', 'C'])
		await firstReachedServer
		await bothSaved
		await reload(page)
		await expectColumn(page, 'icebox-column', ['A', 'B', 'C'])
	})

	test('Cmd+Z after two quick drags of the same card undoes the second, though it was still waiting for the first', async ({
		page,
	}) => {
		for (const title of ['A', 'B', 'C']) await addStory(page, title)
		let release = () => {}
		const held = new Promise<void>(resolve => (release = resolve))
		await page.route('**/tracker/*', async route => {
			if ((route.request().postData() ?? '').includes('reorder')) await held
			await route.fallback()
		})
		await drag(page, story(page, 'A'), story(page, 'C'), 'bottom', false)
		await expectColumn(page, 'icebox-column', ['B', 'C', 'A'])
		await drag(page, story(page, 'A'), story(page, 'B'), 'top', false)
		await expectColumn(page, 'icebox-column', ['A', 'B', 'C'])
		await page.keyboard.press('ControlOrMeta+z')
		const undone = saved(page, 'undo')
		release()
		await undone
		await expectColumn(page, 'icebox-column', ['B', 'C', 'A'])
		await reload(page)
		await expectColumn(page, 'icebox-column', ['B', 'C', 'A'])
	})

	for (const firstSave of ['is slow', 'fails'] as const) {
		test(`a card dragged across and then again stays in its new column when the first save ${firstSave}`, async ({ page }) => {
			test.setTimeout(60_000)
			for (const title of ['X', 'A', 'B', 'P', 'Q']) await addStory(page, title)
			await drag(page, story(page, 'P'), column(page, 'current-column'))
			await drag(page, story(page, 'Q'), story(page, 'P'), 'bottom')
			await expectColumn(page, 'current-column', ['P', 'Q'])
			await expectColumn(page, 'icebox-column', ['X', 'A', 'B'])

			const isReorder = (r: Request) => r.method() === 'POST' && (r.postData() ?? '').includes('reorder')
			const board = () => Promise.all([titles(page, 'current-column'), titles(page, 'icebox-column')])
			// Every order the board shows from here on
			const watch = () =>
				page.evaluate(() => {
					const seen: string[] = []
					Object.assign(window, { seen })
					const inColumn = (id: string) =>
						[...document.querySelectorAll(`[data-column="${id}"] [aria-label^="Story: "]`)]
							.map(card => (card.getAttribute('aria-label') ?? '').slice(-1))
							.join('')
					const look = () => {
						const now = `${inColumn('current-column')}|${inColumn('icebox-column')}`
						if (seen.at(-1) !== now) seen.push(now)
					}
					look()
					new MutationObserver(look).observe(document.body, { childList: true, subtree: true, attributes: true })
				})
			const seen = () => page.evaluate(() => ('seen' in window && Array.isArray(window.seen) ? window.seen.join(' ') : ''))

			// Across next to one card, then above it, with the first save held until both drops are made
			const dragTwice = async (over: string, expected: [current: string[], icebox: string[]]) => {
				const held: { request?: Request } = {}
				let release = () => {}
				const bothDropped = new Promise<void>(resolve => (release = resolve))
				const hold = async (route: Route) => {
					if (held.request || !isReorder(route.request())) return route.fallback()
					held.request = route.request()
					await bothDropped
					await (firstSave === 'fails' ? route.abort() : route.continue())
				}
				await page.route(/\/tracker\/[^/]+\.data/, hold)
				await drag(page, story(page, 'X'), story(page, over), 'bottom', false)
				await expect.poll(() => held.request !== undefined).toBe(true)
				await drag(page, story(page, 'X'), story(page, over), 'top', false)
				await expect.poll(board).toEqual(expected)

				await watch()
				const secondSaved = page.waitForResponse(r => isReorder(r.request()) && r.request() !== held.request)
				release()
				expect((await secondSaved).ok()).toBe(true)
				await page.waitForResponse(r => isBoardLoad(r.request()))
				await page.waitForTimeout(500)
				expect(await seen()).toBe(expected.map(titles => titles.join('')).join('|'))
				await page.unroute(/\/tracker\/[^/]+\.data/, hold)
				await reload(page)
				await expect.poll(board).toEqual(expected)
			}
			await dragTwice('P', [
				['X', 'P', 'Q'],
				['A', 'B'],
			])
			await dragTwice('A', [
				['P', 'Q'],
				['X', 'A', 'B'],
			])
		})
	}

	test('accepted points stay in the current iteration and do not pull in backlog work', async ({ page }) => {
		await addStory(page, 'Eight', '8')
		await addStory(page, 'Four', '4')
		await drag(page, story(page, 'Eight'), column(page, 'current-column'))
		await drag(page, story(page, 'Four'), story(page, 'Eight'), 'bottom')
		await expectColumn(page, 'current-column', ['Eight', 'Four'])
		const currentHeader = page.getByRole('button', { name: /Current/ }).filter({ hasText: 'Pts:' })
		await expect(currentHeader).toContainText('Pts: 0 of 8')

		for (const action of ['Start', 'Finish', 'Deliver', 'Accept']) await transition(page, 'Eight', action)
		await expect(currentHeader).toContainText('Pts: 8 of 8')
		await reload(page)
		await expect(currentHeader).toContainText('Pts: 8 of 8')
		await expect(page.getByText('Show 1 accepted story')).toBeVisible()
	})

	test('a manual velocity survives a reload', async ({ page }) => {
		const control = page.getByTitle(/^Velocity\./)
		await expect(control).toContainText('10')
		await control.click()
		await page.locator('input[type="number"]').fill('3')
		const done = saved(page, 'setVelocity')
		await page.keyboard.press('Enter')
		await expect(control).toContainText('3')
		await done
		await reload(page)
		await expect(control).toContainText('3')
	})
})
