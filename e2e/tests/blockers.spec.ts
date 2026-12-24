import { test, expect, type Locator, type Page } from '@playwright/test'
import { z } from 'zod'
import {
	boardActionSaved,
	createApiKey,
	createProject,
	errorToast,
	isBoardLoad,
	mcp,
	openBoard,
	signupFreshUser,
	waitForHydration,
} from '../utils/fixtures'

const story = (page: Page, title: string): Locator => page.getByRole('button', { name: `Story: ${title}` })
const Saved = z.object({ id: z.string(), number: z.number() })

test.describe('Stories that wait for other stories', () => {
	test('an open board, a visitor included, unblocks the story when the other one is accepted', async ({ page, browser }) => {
		await signupFreshUser(page)
		const projectId = await createProject(page, `Waiting ${Date.now()}`)
		const key = await createApiKey(page)
		await mcp(page, key, 'update_project', { projectId, isPublic: true })
		const add = async (title: string) => Saved.parse(await mcp(page, key, 'create_story', { projectId, title, state: 'started' }))
		const [ship, sign] = [await add('Ship it'), await add('Sign the contract')]

		const guestContext = await browser.newContext({ baseURL: test.info().project.use.baseURL })
		const guest = await guestContext.newPage()
		try {
			await openBoard(page, projectId)
			await openBoard(guest, projectId)
			await expect(story(page, 'Ship it')).toBeVisible()
			await expect(page.getByText('Blocked', { exact: true })).toHaveCount(0)

			await mcp(page, key, 'update_story', { projectId, storyId: ship.id, blockedBy: [sign.id] })
			for (const board of [page, guest]) {
				await expect(story(board, 'Ship it').getByTitle(`Blocked by TR-${sign.number} Sign the contract`)).toHaveText('Blocked', {
					timeout: 10_000,
				})
				await expect(story(board, 'Sign the contract').getByText('Blocked', { exact: true })).toHaveCount(0)
			}
			await story(guest, 'Ship it').getByText('Ship it', { exact: true }).click()
			await expect(guest.getByRole('link', { name: `TR-${sign.number} Sign the contract` })).toBeVisible()
			await expect(guest.getByRole('button', { name: /blocker/ })).toHaveCount(0)

			await mcp(page, key, 'update_story', { projectId, storyId: sign.id, state: 'accepted' })
			for (const board of [page, guest]) {
				await expect(board.getByRole('group', { name: 'Blocked by' })).toHaveCount(0, { timeout: 10_000 })
				await expect(board.getByText('Blocked', { exact: true })).toHaveCount(0, { timeout: 10_000 })
			}
		} finally {
			await guestContext.close()
		}
	})

	test('accepting a story that still waits asks first, and it can stop waiting', async ({ page }) => {
		await signupFreshUser(page)
		const projectId = await createProject(page, `Accept waiting ${Date.now()}`)
		const key = await createApiKey(page)
		const add = async (title: string) =>
			Saved.parse(await mcp(page, key, 'create_story', { projectId, title, state: 'delivered' }))
		const [first, second, gate] = [await add('First'), await add('Second'), await add('Gate')]
		for (const { id } of [first, second]) await mcp(page, key, 'update_story', { projectId, storyId: id, blockedBy: [gate.id] })
		await openBoard(page, projectId)

		const asked: string[] = []
		let answer = false
		page.on('dialog', dialog => {
			asked.push(dialog.message())
			void (answer ? dialog.accept() : dialog.dismiss())
		})
		const accept = story(page, 'First').getByRole('button', { name: 'Accept story' })
		await accept.click()
		await expect.poll(() => asked).toEqual([`This story is blocked by TR-${gate.number} Gate\n\nAccept it anyway?`])
		await expect(accept).toBeVisible()
		answer = true
		const accepted = boardActionSaved(page, 'transition')
		await accept.click()
		await accepted
		await expect(story(page, 'First')).toHaveCount(0)

		const card = story(page, 'Second')
		await card.getByText('Second', { exact: true }).click()
		const removed = boardActionSaved(page, 'removeBlocker')
		await card.getByRole('button', { name: `Remove blocker TR-${gate.number}` }).click()
		await removed
		await page.keyboard.press('Escape')
		await expect(card.getByText('Blocked', { exact: true })).toHaveCount(0)
		await card.getByRole('button', { name: 'Accept story' }).click()
		await expect(card).toHaveCount(0)
		expect(asked).toHaveLength(2)
	})

	test('one picker takes a story by title or number, or a note, all from the keyboard', async ({ page }) => {
		test.setTimeout(60_000)
		await signupFreshUser(page)
		const projectId = await createProject(page, `Picking ${Date.now()}`)
		const key = await createApiKey(page)
		const add = async (title: string, state: string) =>
			Saved.parse(await mcp(page, key, 'create_story', { projectId, title, state }))
		const launch = await add('Launch', 'started')
		const contract = await add('Sign the contract', 'started')
		const posters = await add('Print posters', 'unscheduled')
		const party = await add('Party', 'unstarted')
		await mcp(page, key, 'update_story', { projectId, storyId: party.id, blockedBy: [launch.id] })
		await openBoard(page, projectId, `?story=${launch.number}`)
		const card = story(page, 'Launch')
		const picker = card.getByRole('combobox', { name: 'Blocked by' })
		const options = card.getByRole('listbox', { name: 'Blocked by' }).getByRole('option')
		const addBlocker = card.getByRole('button', { name: 'Add blocker' })

		// Esc leaves nothing behind and gives the focus back
		await card.getByRole('button', { name: 'Mark blocked' }).press('Enter')
		await expect(picker).toBeFocused()
		await page.keyboard.press('Escape')
		await expect(picker).toHaveCount(0)
		await expect(card.getByRole('button', { name: 'Mark blocked' })).toBeFocused()

		// By part of its title
		await page.keyboard.press('Enter')
		await picker.fill('contract')
		await expect(options).toHaveText([`TR-${contract.number}Sign the contractStarted`, 'Add note contract'])
		let saved = boardActionSaved(page, 'addBlocker')
		await page.keyboard.press('Enter')
		await expect(addBlocker).toBeFocused()
		await saved

		// By its number
		await page.keyboard.press('Enter')
		await picker.fill(`#${posters.number}`)
		saved = boardActionSaved(page, 'addBlocker')
		await page.keyboard.press('Enter')
		await saved

		// One that waits for this story can't be picked
		await page.keyboard.press('Enter')
		await picker.fill('party')
		await expect(options.first()).toHaveAttribute('aria-disabled', 'true')
		await expect(options.first()).toContainText('Waits for this')
		await page.keyboard.press('Enter')
		await expect(picker).toBeVisible()

		// A note, and the note changed
		await picker.fill('Keys from the bank')
		saved = boardActionSaved(page, 'setBlocked')
		await page.keyboard.press('Enter')
		await saved
		await card.getByRole('button', { name: 'Keys from the bank' }).press('Enter')
		await expect(picker).toHaveValue('Keys from the bank')
		await picker.fill('Print')
		await expect(options.first()).toHaveText('Change note to Print')
		saved = boardActionSaved(page, 'setBlocked')
		await page.keyboard.press('Enter')
		await saved

		const by = card.getByRole('group', { name: 'Blocked by' })
		await expect(by.getByRole('listitem')).toHaveText([
			'Print',
			`TR-${contract.number} Sign the contractStarted`,
			`TR-${posters.number} Print postersIcebox`,
		])

		// Removing moves the focus along, and ends on the button that starts again
		await by.getByRole('button', { name: 'Remove note' }).press('Enter')
		await expect(by.getByRole('button', { name: `Remove blocker TR-${contract.number}` })).toBeFocused()
		await page.keyboard.press('Enter')
		await expect(by.getByRole('button', { name: `Remove blocker TR-${posters.number}` })).toBeFocused()
		await page.keyboard.press('Enter')
		await expect(card.getByRole('button', { name: 'Mark blocked' })).toBeFocused()
		await page.keyboard.press('Escape')
		await expect(card).toBeFocused()
		await expect(card.getByText('Blocked', { exact: true })).toHaveCount(0)
	})

	test('an open story says when its last blocker is accepted, and each side links to the other', async ({ page }) => {
		test.setTimeout(60_000)
		await signupFreshUser(page)
		const projectId = await createProject(page, `Both ways ${Date.now()}`)
		const key = await createApiKey(page)
		const add = async (title: string, state: string) =>
			Saved.parse(await mcp(page, key, 'create_story', { projectId, title, state }))
		const [ship, sign] = [await add('Ship it', 'started'), await add('Sign the contract', 'unscheduled')]
		await mcp(page, key, 'update_story', { projectId, storyId: ship.id, blockedBy: [sign.id] })
		await openBoard(page, projectId)

		// The mark spells it out for the keyboard
		const card = story(page, 'Ship it')
		await expect(card).toHaveAccessibleDescription(new RegExp(`^Blocked by TR-${sign.number} Sign the contract\\.`))
		const spelled = card.getByText(`TR-${sign.number} Sign the contract`, { exact: true })
		await expect(spelled).toBeHidden()
		await page.keyboard.press('Tab')
		await card.focus()
		await expect(spelled).toBeVisible()

		await page.keyboard.press('Enter')
		await card.getByRole('link', { name: `TR-${sign.number} Sign the contract` }).press('Enter')
		const other = story(page, 'Sign the contract')
		await expect(page).toHaveURL(new RegExp(`story=${sign.number}$`))
		await expect(other).toBeFocused()
		await other
			.getByRole('list', { name: 'Blocks' })
			.getByRole('link', { name: `TR-${ship.number} Ship it` })
			.click()
		const by = card.getByRole('group', { name: 'Blocked by' })
		await expect(by.getByRole('status')).toHaveText('Blocked by')

		await mcp(page, key, 'update_story', { projectId, storyId: sign.id, state: 'accepted' })
		await expect(by.getByRole('status')).toHaveText('Unblocked', { timeout: 10_000 })
		await expect(by.getByRole('listitem')).toHaveText(`TR-${sign.number} Sign the contractAccepted`)
		await expect(card.getByText('Blocked', { exact: true })).toHaveCount(0)
	})
})

test.describe('Typing what blocks a story', () => {
	test.beforeEach(() => test.setTimeout(60_000))

	/** A board with Launch open, and more stories by title and state. */
	async function open(page: Page, others: Record<string, string> = {}, note?: string, isLive = true) {
		await signupFreshUser(page)
		const projectId = await createProject(page, `Typing ${Date.now()}`)
		const key = await createApiKey(page)
		const agent = (tool: string, args: Record<string, unknown>) => mcp(page, key, tool, { projectId, ...args })
		const add = async (title: string, state: string) => Saved.parse(await agent('create_story', { title, state }))
		const launch = await add('Launch', 'unstarted')
		const made: Record<string, z.infer<typeof Saved>> = {}
		for (const [title, state] of Object.entries(others)) made[title] = await add(title, state)
		if (note !== undefined) await agent('update_story', { storyId: launch.id, blockedReason: note })
		if (isLive) await openBoard(page, projectId, `?story=${launch.number}`)
		else {
			// The page's end of the socket never opens, so it hears of nothing
			await page.routeWebSocket(/\/live$/, () => {})
			await page.goto(`/tracker/${projectId}?story=${launch.number}`)
			await waitForHydration(page)
		}
		const card = story(page, 'Launch')
		const Read = z.object({ blockedReason: z.string().nullable(), blockedBy: z.array(z.object({ number: z.number() })) })
		return {
			made,
			agent,
			launch,
			card,
			change: (args: Record<string, unknown>) => agent('update_story', { storyId: launch.id, ...args }),
			saved: async () => Read.parse(await agent('get_story', { storyId: launch.id })),
			mark: card.getByRole('button', { name: 'Mark blocked' }),
			picker: card.getByRole('combobox', { name: 'Blocked by' }),
			options: card.getByRole('listbox', { name: 'Blocked by' }).getByRole('option'),
			by: card.getByRole('group', { name: 'Blocked by' }),
		}
	}
	const drafts = (page: Page) => page.evaluate(() => Object.keys(localStorage).filter(k => /^draft:.*:(note|blocker)$/.test(k)))
	const failSaves = (page: Page) =>
		page.route(/\/tracker\/[^/]+\.data/, route => (route.request().method() === 'POST' ? route.abort() : route.fallback()))

	test('a note comes back after clicking outside, Tab and a reload, until Esc', async ({ page }) => {
		const { card, mark, picker } = await open(page)
		await mark.click()
		await picker.fill('Waiting for the bank')
		await card.getByText('Story type').click()
		await expect(picker).toHaveCount(0)
		await mark.click()
		await expect(picker).toHaveValue('Waiting for the bank')

		await picker.fill('Waiting for the bank keys')
		await picker.press('Tab')
		await expect(picker).toHaveCount(0)
		await page.reload()
		await waitForHydration(page)
		await mark.click()
		await expect(picker).toHaveValue('Waiting for the bank keys')

		await picker.press('Escape')
		await mark.click()
		await expect(picker).toHaveValue('')
		expect(await drafts(page)).toEqual([])
	})

	test('a note that was not saved comes back, and goes once it is', async ({ page }) => {
		const { mark, picker, by, saved } = await open(page)
		await failSaves(page)
		await mark.click()
		await picker.fill('Waiting for the bank')
		await picker.press('Enter')
		await expect(errorToast(page, 'Not saved')).toHaveCount(1)
		await expect(by).toHaveCount(0)
		await mark.click()
		await expect(picker).toHaveValue('Waiting for the bank')

		await page.unrouteAll()
		const done = boardActionSaved(page, 'setBlocked')
		await picker.press('Enter')
		await done
		expect((await saved()).blockedReason).toBe('Waiting for the bank')
		await expect.poll(() => drafts(page)).toEqual([])
	})

	test('a live update that moves the card keeps the picker open, with the text and the cursor', async ({ page }) => {
		const { mark, picker, change } = await open(page)
		await mark.click()
		await picker.fill('Waiting for keys')
		await picker.press('ArrowLeft')
		await change({ state: 'unscheduled' })
		await expect(page.locator('[data-column="icebox-column"]').getByLabel('Story title')).toBeVisible({ timeout: 10_000 })
		await expect(picker).toBeFocused()
		await page.keyboard.type('!')
		await expect(picker).toHaveValue('Waiting for key!s')
	})

	test('changing a note never picks a story: a number is a note, and an emptied one is removed', async ({ page }) => {
		const { made, card, picker, options, by, saved } = await open(page, { Contract: 'started' }, 'Bank keys')
		const note = String(made.Contract.number)
		await card.getByRole('button', { name: 'Bank keys' }).click()
		await picker.fill(note)
		await expect(options).toHaveText([`Change note to ${note}`])
		let done = boardActionSaved(page, 'setBlocked')
		await picker.press('Enter')
		await done
		expect(await saved()).toEqual({ blockedReason: note, blockedBy: [] })

		await by.getByRole('button', { name: note, exact: true }).click()
		await picker.fill('')
		await expect(options).toHaveText(['Remove note'])
		done = boardActionSaved(page, 'setBlocked')
		await picker.press('Enter')
		await done
		expect(await saved()).toEqual({ blockedReason: null, blockedBy: [] })
		await expect(by).toHaveCount(0)
	})

	test('a live update never puts another story under the highlight', async ({ page }) => {
		const { made, agent, mark, picker, options, saved } = await open(page, {
			'Paint the sign': 'unstarted',
			'Paint the door': 'unscheduled',
		})
		const lit = options.and(page.locator('.bg-slate-700\\/70'))
		await mark.click()
		await picker.fill('paint')
		await expect(lit).toContainText('Paint the sign')
		// A started story is listed first
		await agent('create_story', { title: 'Paint the van', state: 'started' })
		await expect(options.first()).toContainText('Paint the van', { timeout: 10_000 })
		await expect(lit).toContainText('Paint the sign')
		await expect(picker).toHaveValue('paint')

		await agent('update_story', { storyId: made['Paint the sign'].id, state: 'accepted' })
		await expect(options.filter({ hasText: 'Paint the sign' })).toHaveCount(0, { timeout: 10_000 })
		await expect(lit).toHaveCount(0)
		await picker.press('Enter')
		await expect(picker).toBeVisible()
		expect((await saved()).blockedBy).toEqual([])
		await picker.press('ArrowDown')
		const done = boardActionSaved(page, 'addBlocker')
		await picker.press('Enter')
		await done
		expect((await saved()).blockedBy).toHaveLength(1)
	})

	test('a teammate’s note is never undone, and a real clash asks which to keep', async ({ page }) => {
		const { card, picker, change, saved } = await open(page, {}, 'Bank keys')
		await card.getByRole('button', { name: 'Bank keys' }).click()
		await change({ blockedReason: 'Theirs' })
		await expect(picker).toHaveValue('Theirs', { timeout: 10_000 })
		await picker.press('Enter')
		await expect(picker).toHaveCount(0)
		expect((await saved()).blockedReason).toBe('Theirs')

		await card.getByRole('button', { name: 'Theirs' }).click()
		await picker.fill('Mine')
		await change({ blockedReason: 'Theirs again' })
		const clash = card.getByRole('group', { name: 'Note draft' })
		await expect(clash.getByText('Theirs again')).toBeVisible({ timeout: 10_000 })
		await picker.press('Enter')
		await expect(picker).toHaveValue('Mine')
		expect((await saved()).blockedReason).toBe('Theirs again')
		// Reachable from the keyboard
		await picker.press('Tab')
		await expect(clash.getByRole('button', { name: 'Use this' })).toBeFocused()
		const done = boardActionSaved(page, 'setBlocked')
		await clash.getByRole('button', { name: 'Save draft' }).click()
		await done
		expect((await saved()).blockedReason).toBe('Mine')
		await expect.poll(() => drafts(page)).toEqual([])
	})

	test('a note typed before hearing of a teammate’s is refused and kept', async ({ page }) => {
		const { card, mark, picker, change, saved } = await open(page, {}, undefined, false)
		await mark.click()
		await picker.fill('Mine')
		await change({ blockedReason: 'Theirs' })
		await picker.press('Enter')
		await expect(errorToast(page, 'Yours is kept as a draft.')).toHaveCount(1)
		expect((await saved()).blockedReason).toBe('Theirs')
		await card.getByRole('button', { name: 'Add blocker' }).click()
		await expect(picker).toHaveValue('Mine')
		await card.getByRole('group', { name: 'Note draft' }).getByRole('button', { name: 'Use this' }).click()
		await expect(card.getByRole('button', { name: 'Theirs' })).toBeVisible()
		expect(await drafts(page)).toEqual([])
	})

	test('a refused note is back in the picker at once, before the board has reloaded', async ({ page }) => {
		const { card, mark, picker, change } = await open(page, {}, undefined, false)
		await mark.click()
		await picker.fill('Mine')
		await change({ blockedReason: 'Theirs' })
		const [asked, released] = [Promise.withResolvers<void>(), Promise.withResolvers<void>()]
		await page.route(/\/tracker\/[^/]+\.data/, async route => {
			if (isBoardLoad(route.request())) {
				asked.resolve()
				await released.promise
			}
			await route.fallback()
		})
		await picker.press('Enter')
		await expect(errorToast(page, 'Yours is kept as a draft.')).toHaveCount(1)
		await asked.promise
		await page.waitForTimeout(300)
		await card.getByRole('button', { name: /^(Mark blocked|Add blocker)$/ }).click()
		await expect(picker).toHaveValue('Mine')
		released.resolve()
		await expect(card.getByRole('group', { name: 'Note draft' }).getByText('Theirs')).toBeVisible()
		await expect(picker).toHaveValue('Mine')
	})

	test('a blocker shows while its save is slow, and goes again when it fails', async ({ page }) => {
		const { made, mark, picker, by, card, saved } = await open(page, { Contract: 'started' })
		const gate = Promise.withResolvers<void>()
		await page.route(/\/tracker\/[^/]+\.data/, async route => {
			if (route.request().method() === 'POST') await gate.promise
			await route.continue()
		})
		await mark.click()
		await picker.fill('contract')
		let done = boardActionSaved(page, 'addBlocker')
		await picker.press('Enter')
		const row = by.getByRole('listitem').filter({ hasText: 'Contract' })
		const remove = by.getByRole('button', { name: `Remove blocker TR-${made.Contract.number}` })
		await expect(row).toBeVisible()
		await expect(remove).toBeDisabled()
		await expect(card.getByText('Blocked', { exact: true })).toBeVisible()
		gate.resolve()
		await done
		await expect(remove).toBeEnabled()
		expect((await saved()).blockedBy).toHaveLength(1)

		await page.unrouteAll()
		await failSaves(page)
		await remove.click()
		await expect(errorToast(page, 'Not saved')).toHaveCount(1)
		await expect(row).toBeVisible()
		await page.unrouteAll()
		done = boardActionSaved(page, 'removeBlocker')
		await remove.click()
		await done
		await failSaves(page)
		await mark.click()
		await picker.fill('contract')
		await picker.press('Enter')
		await expect(errorToast(page, 'Not saved')).not.toHaveCount(0)
		await expect(by).toHaveCount(0)
		await expect(mark).toBeFocused()
		expect((await saved()).blockedBy).toEqual([])
	})

	test('says when a number finds nothing', async ({ page }) => {
		const { card, mark, picker } = await open(page)
		await mark.click()
		await picker.fill('#99')
		await expect(card.getByRole('status').filter({ hasText: 'No open story TR-99' })).toBeVisible()
	})
})
