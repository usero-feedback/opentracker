import { expect, test, type Page } from '@playwright/test'
import { z } from 'zod'
import {
	clipboardText,
	createApiKey,
	createProject,
	mcp,
	ON_TITLE,
	openBoard,
	PROJECT_URL,
	reloadInPlace,
	searchFor,
	signupFreshUser,
	waitForHydration,
} from '../utils/fixtures'

const Created = z.object({ id: z.string(), number: z.number() })

const card = (page: Page, title: string) => page.getByRole('button', { name: `Story: ${title}`, exact: true })
const titles = (page: Page, column: 'current' | 'icebox') =>
	page
		.locator(`[data-column="${column}-column"] [data-card]`)
		.evaluateAll(cards => cards.map(c => (c.getAttribute('aria-label') ?? '').replace('Story: ', '')))
// The ring is what says where the keys will land. Solid: a dashed line is only where the focus is
const ringed = (page: Page) =>
	page
		.locator('[data-card]')
		.evaluateAll(cards =>
			cards
				.filter(c => getComputedStyle(c).outlineStyle === 'solid')
				.map(c => (c.getAttribute('aria-label') ?? '').replace('Story: ', '')),
		)
const expectOn = async (page: Page, title: string) => {
	await expect(card(page, title)).toBeFocused()
	await expect.poll(() => ringed(page)).toEqual([title])
	await expect(card(page, title)).toBeInViewport()
}

/** On a story as Tab would leave someone: a real key, then the focus. A script's focus alone, or Shift after it, arms nothing. */
const arriveAt = async (page: Page, title: string) => {
	await page.keyboard.press('Tab')
	await card(page, title).focus()
	await expectOn(page, title)
}

const button = (page: Page, title: string, name: string) => card(page, title).getByRole('button', { name, exact: true })

/** What the page saves, in order: [{ type, action, points }] */
function saves(page: Page) {
	const sent: string[] = []
	page.on('request', r => {
		if (r.method() !== 'POST') return
		const json = new URLSearchParams(r.postData() ?? '').get('json')
		if (json === null) return
		const { type, action, points } = Save.parse(JSON.parse(json))
		sent.push([type, action, points].filter(Boolean).join(' '))
	})
	return sent
}
const Save = z.object({ type: z.string(), action: z.string().optional(), points: z.string().optional() })

/** The page goes by what the browser says it runs on, which here may not be this machine. */
const commandKey = (page: Page) => page.evaluate(() => (/Mac/.test(navigator.userAgent) ? 'Meta' : 'Control'))

/** Current: Refund (delivered), Postcode (started), Receipt, Reminder. Icebox: Apple, Gift, Dark. */
async function setup(page: Page) {
	await signupFreshUser(page)
	const projectId = await createProject(page, 'Acme web')
	const key = await createApiKey(page)
	const ids = new Map<string, string>()
	const create = async (title: string, args: Record<string, unknown> = {}) => {
		const { id } = Created.parse(await mcp(page, key, 'create_story', { projectId, title, ...args }))
		ids.set(title, id)
	}
	const idOf = (title: string) => ids.get(title) ?? ''
	await create('Refund', { state: 'delivered', points: 2 })
	await create('Postcode', { state: 'started', points: 1 })
	await create('Receipt', { state: 'unstarted', points: 2 })
	await create('Reminder', { state: 'unstarted', points: 8 })
	for (const title of ['Apple', 'Gift', 'Dark']) await create(title)
	const update = (title: string, args: Record<string, unknown>) =>
		mcp(page, key, 'update_story', { projectId, storyId: idOf(title), ...args })
	await openBoard(page, projectId)
	expect(await titles(page, 'current')).toEqual(['Refund', 'Postcode', 'Receipt', 'Reminder'])
	expect(await titles(page, 'icebox')).toEqual(['Apple', 'Gift', 'Dark'])
	return { projectId, create, update }
}

test.describe('Moving around', () => {
	test('j, k and the arrows go from story to story, and across', async ({ page }) => {
		await setup(page)
		expect(await ringed(page)).toEqual([])
		await page.keyboard.press('j')
		await expectOn(page, 'Refund')
		await page.keyboard.press('j')
		await expectOn(page, 'Postcode')
		await page.keyboard.press('ArrowDown')
		await expectOn(page, 'Receipt')
		await page.keyboard.press('k')
		await expectOn(page, 'Postcode')
		await page.keyboard.press('ArrowUp')
		await page.keyboard.press('ArrowUp')
		// The first and last stay put
		await expectOn(page, 'Refund')

		await page.keyboard.press('ArrowRight')
		await expect(page.locator('[data-column="icebox-column"] [data-card]:focus')).toHaveCount(1)
		await page.keyboard.press('ArrowRight')
		await expect(page.locator('[data-column="icebox-column"] [data-card]:focus')).toHaveCount(1)
		await page.keyboard.press('ArrowLeft')
		await expect(page.locator('[data-column="current-column"] [data-card]:focus')).toHaveCount(1)

		// Enter opens it and closes it again
		await arriveAt(page, 'Postcode')
		await page.keyboard.press('Enter')
		await expect(card(page, 'Postcode').getByLabel('Story title')).toBeVisible()
		await page.keyboard.press('j')
		await expectOn(page, 'Receipt')
		await page.keyboard.press('k')
		await page.keyboard.press('Enter')
		await expect(card(page, 'Postcode').getByLabel('Story title')).toHaveCount(0)
		await expectOn(page, 'Postcode')
	})

	test('goes on from a checkbox in a story', async ({ page }) => {
		await setup(page)
		await card(page, 'Postcode').getByRole('checkbox', { name: 'Select story' }).click()
		await page.keyboard.press('j')
		await expectOn(page, 'Receipt')
	})

	test('goes on past "Show more", on the board and in Done', async ({ page }) => {
		await signupFreshUser(page)
		await waitForHydration(page)
		const day = 24 * 60 * 60 * 1000
		const rows = Array.from({ length: 600 }, (_, i) => {
			const date = new Date(Date.now() - (30 + Math.floor(i / 10)) * day).toISOString().slice(0, 10)
			return i % 2 ? `${i + 1},Idea ${i},feature,unscheduled,1,` : `${i + 1},Shipped ${i},feature,accepted,1,${date}`
		})
		await page.getByLabel('Start from a Pivotal Tracker export').setInputFiles({
			name: 'long.csv',
			mimeType: 'text/csv',
			buffer: Buffer.from(['Id,Title,Type,Current State,Estimate,Accepted at', ...rows].join('\n')),
		})
		await page.getByRole('button', { name: 'Import 600 stories' }).click()
		await page.waitForURL(PROJECT_URL, { timeout: 30_000 })
		const board = page.url()
		for (const view of ['icebox', 'done']) {
			await page.goto(`${board}?view=${view}`)
			await waitForHydration(page)
			const cards = page.locator('[data-lane] [data-card]')
			await expect(page.getByRole('button', { name: /^Show \d+ more/ })).toBeVisible()
			const count = await cards.count()
			const last = (await cards.last().getAttribute('data-card')) ?? ''
			await cards.last().focus()
			await page.keyboard.press('j')
			await expect.poll(() => cards.count()).toBeGreaterThan(count)
			await expect(cards.nth(count)).toBeFocused()
			await page.keyboard.press('k')
			await expect(page.locator(`[data-card="${last}"]`)).toBeFocused()
		}
	})

	test('keys do nothing while typing, in an open list or dialog, or held with others', async ({ page }) => {
		await setup(page)
		await arriveAt(page, 'Postcode')
		for (const keys of ['ControlOrMeta+j', 'Alt+j', 'Shift+J', 'Shift+ArrowDown']) await page.keyboard.press(keys)
		await expect(card(page, 'Postcode')).toBeFocused()

		// An input method composing a character
		await card(page, 'Postcode').evaluate(el => {
			for (const init of [{ isComposing: true }, { keyCode: 229 }])
				el.dispatchEvent(new KeyboardEvent('keydown', { key: 'j', code: 'KeyJ', bubbles: true, ...init }))
		})
		await expect(card(page, 'Postcode')).toBeFocused()

		const add = page.getByLabel('Add a story to the Icebox')
		await add.focus()
		await page.keyboard.type('jk a?')
		await expect(add).toBeFocused()
		await expect(add).toHaveValue('jk a?')
		await add.fill('')

		await card(page, 'Postcode').click(ON_TITLE)
		const comment = card(page, 'Postcode').getByLabel('New comment')
		await comment.focus()
		await page.keyboard.type('jjk')
		await expect(comment).toHaveValue('jjk')
		const state = card(page, 'Postcode').getByRole('combobox', { name: 'State', exact: true })
		await state.focus()
		await page.keyboard.press('j')
		await expect(state).toBeFocused()
		await page.keyboard.press('Enter')
		await page.keyboard.press('j')
		await expect(page.getByRole('listbox')).toBeVisible()
		await page.keyboard.press('Escape')

		await page.keyboard.press('?')
		const dialog = page.getByRole('dialog', { name: 'Keyboard shortcuts' })
		await expect(dialog).toBeVisible()
		const open = page.locator('[role="dialog"][data-state="open"]')
		for (const key of ['j', 'a', '/', 'Enter']) {
			await page.keyboard.press(key)
			await expect(open).toHaveCount(1)
		}
		await expect(dialog).toBeFocused()
		await expect(dialog.getByRole('switch')).toBeChecked()
	})

	test('the arrows scroll for someone using the mouse', async ({ page }) => {
		await setup(page)
		await card(page, 'Postcode').click(ON_TITLE)
		await expect(card(page, 'Postcode').getByLabel('Story title')).toBeVisible()
		expect(await ringed(page)).toEqual([])
		await page.keyboard.press('ArrowDown')
		await expect(card(page, 'Receipt')).not.toBeFocused()
		// Once a key has moved the focus, the arrows do too
		await page.keyboard.press('j')
		await expectOn(page, 'Receipt')
		await page.keyboard.press('ArrowDown')
		await expectOn(page, 'Reminder')
	})

	test('the focus stays on its story while others change the board', async ({ page }) => {
		const { create, update } = await setup(page)
		// After a click, as Safari then draws no ring of its own
		await card(page, 'Refund').getByRole('checkbox', { name: 'Select story' }).click()
		await page.keyboard.press('j')
		await page.keyboard.press('j')
		await expectOn(page, 'Receipt')

		// Others come, go and pass it
		await create('Urgent', { state: 'started' })
		await expect(card(page, 'Urgent')).toBeVisible()
		await expectOn(page, 'Receipt')
		await update('Postcode', { state: 'closed' })
		await expect(card(page, 'Postcode')).toHaveCount(0)
		await expectOn(page, 'Receipt')

		// Moved by someone else, to the top and then to the other column
		await update('Receipt', { state: 'started' })
		await expect(card(page, 'Receipt').getByRole('button', { name: 'Finish story' })).toBeVisible()
		await expectOn(page, 'Receipt')
		await update('Receipt', { state: 'unscheduled' })
		await expect(page.locator('[data-column="icebox-column"]').getByRole('button', { name: 'Story: Receipt' })).toBeVisible()
		await expectOn(page, 'Receipt')
	})

	test('a story someone else takes away leaves nothing focused, and j goes on from there', async ({ page }) => {
		const { update } = await setup(page)
		await arriveAt(page, 'Postcode')
		await page.keyboard.press('ArrowDown')
		await expectOn(page, 'Receipt')
		await update('Receipt', { state: 'closed' })
		await expect(card(page, 'Receipt')).toHaveCount(0)
		await page.waitForTimeout(300)
		expect(await ringed(page)).toEqual([])
		expect(await page.evaluate(() => document.activeElement === document.body)).toBe(true)
		await expect(page.getByText('Receipt is no longer here')).toBeAttached()
		await page.keyboard.press('j')
		await expectOn(page, 'Reminder')
		await update('Reminder', { state: 'closed' })
		await expect(card(page, 'Reminder')).toHaveCount(0)
		await page.keyboard.press('k')
		await expectOn(page, 'Postcode')
	})

	test('a story being moved keeps the keys', async ({ page }) => {
		await setup(page)
		await arriveAt(page, 'Apple')
		await page.keyboard.press('Shift')
		await page.keyboard.press('Space')
		const said = page.locator('[id^="DndLiveRegion"]').first()
		await expect(said).toHaveText('Picked up Apple.')
		await page.waitForTimeout(50)
		await page.keyboard.press('j')
		await page.keyboard.press('ArrowDown')
		await expect(said).toHaveText('Next to Gift in Icebox.')
		await page.keyboard.press('Space')
		await expect.poll(() => titles(page, 'icebox')).toEqual(['Gift', 'Apple', 'Dark'])
		await expectOn(page, 'Apple')
	})

	test('one switch turns single keys off, and the browser remembers', async ({ page }) => {
		await setup(page)
		await page.keyboard.press('?')
		const dialog = page.getByRole('dialog', { name: 'Keyboard shortcuts' })
		await dialog.getByRole('switch', { name: 'Single-key shortcuts' }).click()
		await expect(dialog.getByRole('switch')).not.toBeChecked()
		await page.keyboard.press('Escape')
		await expect(dialog).toBeHidden()
		for (const key of ['j', 'a', '/', '?']) await page.keyboard.press(key)
		await expect(page.getByRole('dialog')).toHaveCount(0)
		expect(await ringed(page)).toEqual([])
		await expect(page.getByLabel('Search stories')).not.toBeFocused()

		// The arrows and Enter are not letters
		await arriveAt(page, 'Refund')
		await page.keyboard.press('ArrowDown')
		await expectOn(page, 'Postcode')
		await reloadInPlace(page)
		await page.keyboard.press('j')
		expect(await ringed(page)).toEqual([])

		await page.getByRole('button', { name: 'Shortcuts ?' }).click()
		await dialog.getByRole('switch').click()
		await page.keyboard.press('Escape')
		await expect(dialog).toBeHidden()
		await page.keyboard.press('j')
		await expectOn(page, 'Refund')
	})

	test('works in every view', async ({ page }) => {
		const { projectId, update } = await setup(page)
		await update('Refund', { state: 'accepted' })
		await openBoard(page, projectId, '?view=icebox')
		await page.keyboard.press('j')
		await page.keyboard.press('j')
		await expectOn(page, 'Gift')
		await openBoard(page, projectId, '?view=done')
		await page.keyboard.press('j')
		await expectOn(page, 'Refund')

		await openBoard(page, projectId, '?view=mine')
		await page.keyboard.press('j')
		await expectOn(page, 'Postcode')
		// Opened from My work, it shows on the board with the focus still on it
		await page.keyboard.press('Enter')
		await expect(card(page, 'Postcode').getByLabel('Story title')).toBeVisible()
		await expect(card(page, 'Postcode')).toBeFocused()

		await openBoard(page, projectId, '?q=i')
		const results = page.getByRole('list', { name: 'Stories found' }).getByRole('button')
		await expect(results.first()).toBeVisible()
		await page.keyboard.press('j')
		await expect(results.first()).toBeFocused()
		await page.keyboard.press('ArrowDown')
		await expect(results.nth(1)).toBeFocused()
	})
})

test.describe('Action keys', () => {
	test('press the button on the card, and go on to the next story when it leaves', async ({ page }) => {
		await setup(page)
		const sent = saves(page)
		await arriveAt(page, 'Refund')
		await page.keyboard.press('ArrowDown')
		await page.keyboard.press('f')
		await expect(button(page, 'Postcode', 'Deliver story')).toBeVisible()
		// Changed where it stands, so the keys stay on it
		await expectOn(page, 'Postcode')
		await expect(button(page, 'Postcode', 'Deliver story')).toBeEnabled()
		await page.keyboard.press('d')
		await expect(button(page, 'Postcode', 'Accept story')).toBeEnabled()
		await expect(page.getByText('Deliver story: Postcode')).toBeAttached()
		await expectOn(page, 'Postcode')
		// Where the server put it, which the keys followed
		const order = await titles(page, 'current')
		const next = order[order.indexOf('Postcode') + 1]
		await page.keyboard.press('Shift+A')
		await expect(card(page, 'Postcode')).toHaveCount(0)
		await expectOn(page, next)
		await arriveAt(page, 'Receipt')

		// Already next in line, so starting it moves nothing
		await page.keyboard.press('s')
		await expect(button(page, 'Receipt', 'Finish story')).toBeEnabled()
		await expectOn(page, 'Receipt')
		await expect.poll(() => sent).toEqual(['transition finish', 'transition deliver', 'transition accept', 'transition start'])
		await expect(page.getByRole('dialog')).toHaveCount(0)
	})

	test('a button pressed with the mouse moves no focus and draws no ring', async ({ page }) => {
		await setup(page)
		await button(page, 'Reminder', 'Start story').click()
		await expect(button(page, 'Reminder', 'Finish story')).toBeEnabled()
		await button(page, 'Refund', 'Accept story').click()
		await expect(card(page, 'Refund')).toHaveCount(0)
		await page.waitForTimeout(300)
		expect(await ringed(page)).toEqual([])
		await expect(page.getByText('is no longer here')).toHaveCount(0)
	})

	test('starting a story from further down sends it up, and the keys go on from where it was', async ({ page }) => {
		const { create } = await setup(page)
		await create('Expiry', { state: 'unstarted', points: 4 })
		await create('Last', { state: 'unstarted', points: 1 })
		await expect(card(page, 'Last')).toBeVisible()
		await arriveAt(page, 'Reminder')
		await page.keyboard.press('ArrowDown')
		await expectOn(page, 'Expiry')
		await page.keyboard.press('s')
		await expect(button(page, 'Expiry', 'Finish story')).toBeVisible()
		await expectOn(page, 'Last')
		// Nothing after it, so the one before. Not too soon after the last, or it would be a double press
		await page.waitForTimeout(600)
		await page.keyboard.press('s')
		await expect(button(page, 'Last', 'Finish story')).toBeVisible()
		await expectOn(page, 'Reminder')
	})

	test('digits estimate, p sends to the backlog', async ({ page }) => {
		await setup(page)
		const sent = saves(page)
		await arriveAt(page, 'Apple')
		await page.keyboard.press('ArrowUp')
		// Not on this project's scale, and Start isn't there before an estimate
		for (const key of ['3', '9', 's']) await page.keyboard.press(key)
		await page.keyboard.press('2')
		await expect(button(page, 'Apple', 'Start story')).toBeVisible()
		await expectOn(page, 'Apple')
		expect(sent).toEqual(['update 2'])
		await page.keyboard.press('p')
		await expect.poll(() => titles(page, 'icebox')).toEqual(['Gift', 'Dark'])
		expect(await titles(page, 'current')).toContain('Apple')
		await expectOn(page, 'Gift')
		await page.keyboard.press('p')
		await expectOn(page, 'Dark')
		// The last one has no next, so the keys go with it
		await page.keyboard.press('p')
		await expect.poll(() => titles(page, 'icebox')).toEqual([])
		await expect(card(page, 'Dark')).toBeFocused()
	})

	test('r asks for a reason, Esc goes back to the story, Enter rejects it', async ({ page }) => {
		await setup(page)
		const sent = saves(page)
		await arriveAt(page, 'Refund')
		await page.keyboard.press('ArrowUp')
		await page.keyboard.press('r')
		const reason = card(page, 'Refund').getByLabel('Reason for rejecting')
		await expect(reason).toBeFocused()
		await expect(reason).toHaveValue('')
		await page.keyboard.type('fads')
		await page.keyboard.press('Escape')
		await expectOn(page, 'Refund')
		await page.keyboard.press('r')
		await page.keyboard.type('Wrong amount')
		await page.keyboard.press('Enter')
		await expect(button(page, 'Refund', 'Restart story')).toBeEnabled()
		await expectOn(page, 'Refund')
		await page.keyboard.press('s')
		await expect(button(page, 'Refund', 'Finish story')).toBeVisible()
		expect(sent).toEqual(['transition reject', 'transition restart'])
	})

	test('a reject is announced once it is sent, and never for what is done instead', async ({ page }) => {
		const { create } = await setup(page)
		await create('Coupon', { state: 'delivered', points: 1 })
		await expect(card(page, 'Coupon')).toBeVisible()
		const announced = page.getByText(/^Reject story: /)
		await arriveAt(page, 'Refund')
		await page.keyboard.press('ArrowDown')
		await page.keyboard.press('k')
		await expectOn(page, 'Refund')
		await page.keyboard.press('r')
		await page.keyboard.press('Escape')
		await button(page, 'Refund', 'Accept story').click()
		await expect(card(page, 'Refund')).toHaveCount(0)
		await expect(announced).toHaveCount(0)

		await arriveAt(page, 'Coupon')
		await page.keyboard.press('r')
		await page.keyboard.type('Expired')
		await page.keyboard.press('Enter')
		await expect(button(page, 'Coupon', 'Restart story')).toBeVisible()
		await expect(page.getByText('Reject story: Coupon')).toBeAttached()
	})

	test('a reject sent with its button is announced too', async ({ page }) => {
		const { create } = await setup(page)
		await create('Coupon', { state: 'delivered', points: 1 })
		await expect(card(page, 'Coupon')).toBeVisible()
		for (const [title, send] of [
			['Refund', () => card(page, 'Refund').locator('form').getByRole('button', { name: 'Reject', exact: true }).click()],
			// Not with Tab, which passes over buttons in Safari
			['Coupon', () => card(page, 'Coupon').locator('form').getByRole('button', { name: 'Reject', exact: true }).press('Enter')],
		] as const) {
			await arriveAt(page, title)
			await page.keyboard.press('r')
			await page.keyboard.type('Expired')
			await send()
			await expect(button(page, title, 'Restart story')).toBeVisible()
			await expect(page.getByText(`Reject story: ${title}`)).toBeAttached()
		}
	})

	test('after a click no action key works, whatever else is pressed, until a key has moved to a story', async ({ page }) => {
		await setup(page)
		const sent = saves(page)
		const press = async (...keys: string[]) => {
			for (const key of keys) await page.keyboard.press(key)
		}
		await card(page, 'Refund').click(ON_TITLE)
		await expect(card(page, 'Refund').getByLabel('Story title')).toBeVisible()
		// As a hand makes it: Shift goes down first
		await page.keyboard.down('Shift')
		await page.keyboard.press('A')
		await page.keyboard.up('Shift')
		await press('Shift', 'x', 'Shift+A', 'r', 'Shift+A')
		await page.waitForTimeout(300)
		expect(sent).toEqual([])
		await expect(card(page, 'Refund').getByLabel('Reason for rejecting')).toHaveCount(0)
		expect(await ringed(page)).toEqual([])

		// The same on a story the keyboard had been on
		await press('j')
		await expectOn(page, 'Postcode')
		await card(page, 'Postcode').click(ON_TITLE)
		await expect(card(page, 'Postcode').getByLabel('Story title')).toBeVisible()
		expect(await ringed(page)).toEqual([])
		await press('Shift', 'x', 'f')
		await page.waitForTimeout(300)
		expect(sent).toEqual([])

		await press('j', 'k')
		await expectOn(page, 'Postcode')
		await press('f')
		await expect.poll(() => sent).toEqual(['transition finish'])
	})

	test('To backlog pressed with the mouse goes on to the next button, with the keys still off', async ({ page }) => {
		await setup(page)
		const sent = saves(page)
		await button(page, 'Apple', 'To backlog').click()
		await expect(button(page, 'Gift', 'To backlog')).toBeFocused()
		await page.keyboard.press('Shift')
		await page.keyboard.press('p')
		await page.waitForTimeout(300)
		expect(sent).toEqual(['reorder'])
	})

	test('a key acts once, on a story that shows the focus, and never while typing', async ({ page }) => {
		const { update } = await setup(page)
		const sent = saves(page)
		// Clicked with the mouse: no ring, so nothing to press on
		await card(page, 'Postcode').click(ON_TITLE)
		await expect(card(page, 'Postcode').getByLabel('Story title')).toBeVisible()
		await page.keyboard.press('f')
		// In its fields and lists
		await card(page, 'Postcode').getByLabel('New comment').focus()
		await page.keyboard.type('fsdr2pA')
		await expect(card(page, 'Postcode').getByLabel('New comment')).toHaveValue('fsdr2pA')
		await card(page, 'Postcode').getByLabel('New comment').fill('')
		await card(page, 'Postcode').getByRole('combobox', { name: 'State', exact: true }).focus()
		for (const key of ['f', 'd', 'Shift+A']) await page.keyboard.press(key)
		// On a button of the card, which has the focus instead
		await card(page, 'Postcode').getByRole('checkbox', { name: 'Select story' }).focus()
		await page.keyboard.press('f')
		await button(page, 'Postcode', 'Collapse story').focus()
		await page.keyboard.press('f')
		await page.keyboard.press('Escape')
		await expectOn(page, 'Postcode')

		for (const keys of ['Meta+f', 'Control+f', 'Alt+f', 'Shift+F', 'd', 'r', 'Shift+A', '2', 'p', 's'])
			await page.keyboard.press(keys)
		await card(page, 'Postcode').evaluate(el => {
			for (const init of [{ isComposing: true }, { keyCode: 229 }, { repeat: true }])
				el.dispatchEvent(new KeyboardEvent('keydown', { key: 'f', code: 'KeyF', bubbles: true, ...init }))
		})
		await page.waitForTimeout(300)
		expect(sent).toEqual([])
		await expectOn(page, 'Postcode')

		// Held down, or pressed again before the save is back
		await page.keyboard.down('f')
		await page.keyboard.down('f')
		await page.keyboard.down('f')
		await page.keyboard.up('f')
		await expect(button(page, 'Postcode', 'Deliver story')).toBeEnabled()
		expect(sent).toEqual(['transition finish'])

		// Taken away by someone else, so there is nothing to press on
		await update('Postcode', { state: 'closed' })
		await expect(card(page, 'Postcode')).toHaveCount(0)
		for (const key of ['s', 'f', 'd', 'Shift+A', 'r', '2', 'p']) await page.keyboard.press(key)
		await page.waitForTimeout(300)
		expect(sent).toEqual(['transition finish'])
	})

	test('a story scrolled out of view is shown first, and pressed by the next key', async ({ page }) => {
		const { create } = await setup(page)
		for (let n = 1; n <= 25; n++) await create(`Task ${n}`, { state: 'unstarted', points: 1 })
		await expect(card(page, 'Task 25')).toBeVisible()
		const sent = saves(page)
		await arriveAt(page, 'Refund')
		await page.keyboard.press('ArrowDown')
		await card(page, 'Task 25').scrollIntoViewIfNeeded()
		await expect(card(page, 'Postcode')).not.toBeInViewport()
		await page.keyboard.press('f')
		await expect(card(page, 'Postcode')).toBeInViewport()
		await page.waitForTimeout(200)
		expect(sent).toEqual([])
		await page.keyboard.press('f')
		await expect(button(page, 'Postcode', 'Deliver story')).toBeVisible()
		// Drawn before it is sent
		await expect.poll(() => sent).toEqual(['transition finish'])
	})

	test('none of them work with single keys off, and Cmd+C copies the number', async ({ page }) => {
		await setup(page)
		const sent = saves(page)
		await page.evaluate(() => localStorage.setItem('single-keys', 'off'))
		await arriveAt(page, 'Refund')
		await page.keyboard.press('ArrowDown')
		await page.keyboard.press('f')
		await page.keyboard.press(`${await commandKey(page)}+c`)
		await expect(page.locator('li[data-state="open"]').filter({ hasText: 'Copied TR-2' })).toBeVisible()
		expect(await clipboardText(page)).toBe('TR-2')
		expect(sent).toEqual([])
	})

	test('a visitor has none of them', async ({ page, browser }) => {
		const { projectId } = await setup(page)
		await page.getByRole('button', { name: /^Sharing/ }).click()
		await page.getByRole('switch', { name: 'Public project' }).click()
		await expect(page.getByRole('textbox', { name: 'Public link' })).toBeVisible()
		const guest = await browser.newPage()
		try {
			await openBoard(guest, projectId)
			const sent = saves(guest)
			await guest.keyboard.press('j')
			await guest.keyboard.press('j')
			await expectOn(guest, 'Postcode')
			for (const key of ['s', 'f', 'd', 'Shift+A', 'r', '2', 'p', 'a']) await guest.keyboard.press(key)
			await guest.waitForTimeout(300)
			expect(sent).toEqual([])
			await expectOn(guest, 'Postcode')
			await expect(guest.getByRole('dialog')).toHaveCount(0)
			await guest.keyboard.press('?')
			const dialog = guest.getByRole('dialog', { name: 'Keyboard shortcuts' })
			await expect(dialog.getByRole('term')).toHaveCount(7)
			await expect(dialog).not.toContainText('Accept')
		} finally {
			await guest.close()
		}
	})
})

test.describe('Cmd+K', () => {
	const box = (page: Page) => page.getByLabel('Search stories')
	const list = (page: Page) => page.getByRole('listbox', { name: 'Results' })
	const option = (page: Page, name: string | RegExp) => list(page).getByRole('option', { name })
	const lit = (page: Page) => list(page).locator('[aria-selected="true"]')
	const open = async (page: Page) => {
		await page.keyboard.press(`${await commandKey(page)}+k`)
		await expect(box(page)).toBeFocused()
	}
	const results = (page: Page) => page.getByRole('region', { name: 'Search results' })

	test('does to the focused story what its card can, and Esc goes back to it', async ({ page }) => {
		await setup(page)
		const sent = saves(page)
		await page.keyboard.press('j')
		await page.keyboard.press('j')
		await open(page)
		// The ring stays on the story it is about
		expect(await ringed(page)).toEqual(['Postcode'])
		await expect(list(page).getByRole('group', { name: 'TR-2 Postcode' }).getByRole('option')).toHaveText([
			/^Finish\s*f$/,
			/^Move\s*Space$/,
			/^Copy TR-2/,
			/^Copy link$/,
		])
		// Nothing is lit until chosen, so Enter alone does nothing
		await expect(lit(page)).toHaveCount(0)
		await page.keyboard.press('Enter')
		await expect(list(page)).toBeVisible()
		await page.keyboard.press('Escape')
		await expect(list(page)).toHaveCount(0)
		await expectOn(page, 'Postcode')
		expect(sent).toEqual([])

		await open(page)
		await page.keyboard.press('ArrowDown')
		await expect(lit(page)).toHaveText(/^Finish/)
		await page.keyboard.press('Enter')
		await expect(button(page, 'Postcode', 'Deliver story')).toBeEnabled()
		await expect(list(page)).toHaveCount(0)
		await expectOn(page, 'Postcode')

		// Typed, with the story named beside it; a click works too
		await open(page)
		await page.keyboard.type('deliv')
		await expect(option(page, /^Deliver/)).toHaveText(/TR-2 Postcode\s*d$/)
		await option(page, /^Deliver/).click()
		await expect(button(page, 'Postcode', 'Accept story')).toBeEnabled()
		await expect(box(page)).toHaveValue('')
		expect(sent).toEqual(['transition finish', 'transition deliver'])
	})

	test('has every key of every card', async ({ page }) => {
		const { create } = await setup(page)
		await create('Checked', { state: 'finished', points: 1 })
		await create('Sent back', { state: 'rejected', points: 1 })
		await create('A bug', { type: 'bug' })
		await expect(card(page, 'A bug')).toBeVisible()
		for (const title of ['Refund', 'Postcode', 'Checked', 'Sent back', 'Receipt', 'Apple', 'A bug']) {
			await arriveAt(page, title)
			const keys = await card(page, title)
				.locator('[data-key]')
				.evaluateAll(buttons => buttons.map(b => b.getAttribute('data-key') ?? ''))
			expect(keys.length).toBeGreaterThan(0)
			await open(page)
			const listed = await list(page)
				.getByRole('option')
				.evaluateAll(rows => rows.map(row => [...row.querySelectorAll('kbd')].map(k => k.textContent).join('+')))
			expect(listed).toEqual(expect.arrayContaining(keys))
			await page.keyboard.press('Escape')
		}
		await open(page)
		await page.keyboard.type('add')
		await expect(option(page, /^Add a story/)).toHaveText(/a$/)
		await page.keyboard.press('Escape')
		await page.keyboard.type('keyb')
		await option(page, /^Keyboard shortcuts/).click()
		await expect(page.getByRole('dialog', { name: 'Keyboard shortcuts' })).toBeVisible()
	})

	test('finds stories in a list with the board still there, and all of them one step away', async ({ page }) => {
		const { projectId, update, create } = await setup(page)
		for (let n = 1; n <= 8; n++) await create(`Refund part ${n}`)
		await update('Dark', { title: 'Refund by post', state: 'accepted' })
		const board = `/tracker/${projectId}`
		await open(page)
		await page.keyboard.type('refund')
		await expect(option(page, /TR-/)).toHaveCount(6)
		await expect(lit(page)).toHaveText(/TR-1\s*Refund\s*Current, delivered/)
		await expect(option(page, 'All 9 stories')).toBeVisible()
		await expect(option(page, '1 accepted story')).toBeVisible()
		await expect(page).toHaveURL(board)
		await expect(card(page, 'Reminder')).toBeVisible()
		await expect(results(page)).toHaveCount(0)

		// Enter opens the one lit
		await page.keyboard.press('Enter')
		await expect(card(page, 'Refund').getByLabel('Story title')).toBeVisible()
		await expect(page).toHaveURL(`${board}?story=1`)
		await expect(card(page, 'Refund')).toBeFocused()
		await expect(box(page)).toHaveValue('')
		await page.keyboard.press('Escape')

		await open(page)
		await page.keyboard.type('refund')
		await option(page, 'All 9 stories').click()
		await expect(page).toHaveURL(`${board}?q=refund`)
		await expect(results(page).getByRole('listitem')).toHaveCount(9)
		await expect(list(page)).toHaveCount(0)
		await page.goBack()
		await expect(page).toHaveURL(board)

		await box(page).fill('refund post')
		await expect(option(page, '1 accepted story')).toBeVisible()
		await expect(option(page, /TR-/)).toHaveCount(0)
		await option(page, '1 accepted story').click()
		await expect(results(page).getByRole('listitem')).toHaveText([/Refund by post.*In Done/])
	})

	test('says when it is guessing, in the list and on the page, and opens no guess unasked', async ({ page }) => {
		const { projectId, create } = await setup(page)
		await create('Reciept template')
		await create('Receipts by email')
		await openBoard(page, projectId)
		await open(page)
		await page.keyboard.type('recepit')
		const said = 'Nothing for recepit. Showing receipt.'
		await expect(page.locator('form[role="search"] p[role="status"]')).toHaveText(said)
		await expect(option(page, /TR-/)).toHaveText([/Receipt/, /Receipts by email/])
		await expect(lit(page)).toHaveCount(0)
		await page.keyboard.press('Enter')
		await expect(page).toHaveURL(/\?q=recepit$/)
		await expect(results(page).getByRole('status')).toHaveText(said)
		await expect(results(page).getByRole('listitem')).toHaveCount(2)

		await openBoard(page, projectId)
		await box(page).fill('recepit')
		await option(page, 'All 2 stories').click()
		await expect(page).toHaveURL(/\?q=receipt$/)
		await expect(results(page).getByRole('status')).toHaveText('2 stories')

		await openBoard(page, projectId)
		await box(page).fill('zzzz')
		await expect(page.locator('form[role="search"] p[role="status"]')).toHaveText('No stories match zzzz')
	})

	test('asks once for a run of typing, and shows no answer to anything else', async ({ page }) => {
		await setup(page)
		const asked: string[] = []
		let release = () => {}
		const held = new Promise<void>(resolve => (release = resolve))
		await page.route(/\/search\.data\?/, async route => {
			const query = new URL(route.request().url()).searchParams
			expect(query.get('closed')).toBe('1')
			expect(query.get('near')).toBe('1')
			asked.push(query.get('q') ?? '')
			if (query.get('q') === 'refund') await held
			await route.continue().catch(() => {})
		})
		await open(page)
		await page.keyboard.type('refund', { delay: 30 })
		await expect.poll(() => asked).toEqual(['refund'])
		await box(page).fill('gift')
		await expect(option(page, /TR-/)).toHaveText([/Gift/])
		release()
		await page.waitForTimeout(500)
		await expect(option(page, /TR-/)).toHaveText([/Gift/])
		expect(asked).toEqual(['refund', 'gift'])

		// Typed on, the last answer is dimmed and can't be opened
		await page.route(/\/search\.data\?.*q=dark/, () => {})
		await box(page).fill('dark')
		await expect(list(page).getByRole('group', { includeHidden: true, name: 'Stories' })).toHaveAttribute('inert')
		await expect(lit(page)).toHaveCount(0)
	})

	test('the keys that compose a character leave the list alone', async ({ page }) => {
		const { projectId } = await setup(page)
		await box(page).fill('gift')
		await expect(lit(page)).toHaveText(/Gift/)
		await box(page).evaluate(el => {
			for (const init of [{ isComposing: true }, { keyCode: 229 }])
				for (const key of ['ArrowDown', 'Escape'])
					el.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init }))
		})
		await expect(lit(page)).toHaveText(/Gift/)
		await expect(box(page)).toHaveValue('gift')
		await expect(page).toHaveURL(`/tracker/${projectId}`)
	})

	test('does nothing to a story that someone else changes first', async ({ page }) => {
		const { update } = await setup(page)
		const sent = saves(page)
		await arriveAt(page, 'Postcode')
		await open(page)
		await page.keyboard.press('ArrowDown')
		await expect(lit(page)).toHaveText(/^Finish/)
		await update('Postcode', { state: 'finished' })
		await expect(option(page, /^Deliver/)).toBeVisible()
		await expect(lit(page)).toHaveCount(0)
		await page.keyboard.press('Enter')
		await update('Postcode', { state: 'closed' })
		await expect(option(page, /^Deliver/)).toHaveCount(0)
		await page.keyboard.press('Enter')
		await page.waitForTimeout(300)
		expect(sent).toEqual([])
	})

	test('works from a field with single keys off, moves a story, and leaves the open one open', async ({ page }) => {
		await setup(page)
		await page.evaluate(() => localStorage.setItem('single-keys', 'off'))
		await card(page, 'Postcode').click(ON_TITLE)
		const comment = card(page, 'Postcode').getByLabel('New comment')
		await comment.fill('Half a thought')
		await open(page)
		// Keys that are off aren't shown
		await expect(option(page, /^Finish/)).toHaveText('Finish')
		await page.keyboard.press('Escape')
		await expect(comment).toHaveValue('Half a thought')
		await expect(comment).toBeFocused()

		await arriveAt(page, 'Apple')
		await open(page)
		await page.keyboard.type('move')
		await expect(option(page, /^Move/)).toBeVisible()
		await page.keyboard.press('ArrowUp')
		await page.keyboard.press('Enter')
		const said = page.locator('[id^="DndLiveRegion"]').first()
		await expect(said).toHaveText('Picked up Apple.')
		await page.waitForTimeout(50)
		await page.keyboard.press('ArrowDown')
		await page.keyboard.press('Space')
		await expect.poll(() => titles(page, 'icebox')).toEqual(['Gift', 'Apple', 'Dark'])
		await expectOn(page, 'Apple')
	})

	test('offers a visitor nothing they can not do, and a phone keeps its page', async ({ page, browser }) => {
		const { projectId } = await setup(page)
		await page.getByRole('button', { name: /^Sharing/ }).click()
		await page.getByRole('switch', { name: 'Public project' }).click()
		await expect(page.getByRole('textbox', { name: 'Public link' })).toBeVisible()
		const guest = await browser.newPage()
		try {
			await openBoard(guest, projectId)
			await open(guest)
			await expect(list(guest).getByRole('option')).toHaveText([/state:started/, /type:bug/, /is:blocked/, 'All searches'])
			await guest.keyboard.press('Escape')
			await guest.keyboard.press('j')
			await open(guest)
			await expect(list(guest).getByRole('option')).toHaveText([/^Copy TR-1/, 'Copy link', 'All searches'])
			for (const typed of ['accept', 'add', 'move', 'start']) {
				await box(guest).fill(typed)
				await expect(guest.locator('form[role="search"] p[role="status"]')).toHaveText(`No stories match ${typed}`)
				await expect(list(guest).getByRole('option')).toHaveCount(0)
			}

			await guest.setViewportSize({ width: 390, height: 844 })
			await openBoard(guest, projectId)
			await guest.getByRole('button', { name: 'Search', exact: true }).click()
			await expect(guest.getByRole('list', { name: 'Example searches' })).toBeVisible()
			await box(guest).fill('gift')
			await guest.keyboard.press('Enter')
			await expect(results(guest).getByRole('listitem')).toHaveCount(1)
			await expect(list(guest)).toHaveCount(0)
		} finally {
			await guest.close()
		}
	})
	test('goes to another project, with nothing of this one left on its board', async ({ page, browser }) => {
		await signupFreshUser(page)
		for (const name of ['Marketing site', 'Card reader app']) await createProject(page, name)
		await page.getByLabel('Add a story to the Icebox').fill('Screen stays on')
		await page.keyboard.press('Enter')
		// Saved, not only shown
		await expect(button(page, 'Screen stays on', 'To backlog')).toBeEnabled()
		const reader = new URL(page.url()).pathname
		const projectId = await createProject(page, 'Acme web')
		await page.getByLabel('Add a story to the Icebox').fill('Card form')
		await page.keyboard.press('Enter')
		// Saved, not only shown
		await expect(button(page, 'Card form', 'To backlog')).toBeEnabled()
		await openBoard(page, projectId)
		let asked = 0
		page.on('request', r => {
			if (r.url().includes('/tracker/names')) asked++
		})
		await card(page, 'Card form').getByRole('checkbox', { name: 'Select story' }).check()
		await open(page)
		// The last changed first, without this one
		const projects = list(page).getByRole('group', { name: 'Projects' }).getByRole('option')
		await expect(projects).toHaveText([/Card reader app\s*Project/, /Marketing site\s*Project/])
		await page.keyboard.type('card')
		await expect(projects).toHaveText([/Card reader app/])
		await expect(lit(page)).toHaveText(/Card form/)

		// Slow to come, it says so
		let release = () => {}
		const held = new Promise<void>(resolve => (release = resolve))
		await page.route(`**${reader}.data*`, async route => {
			await held
			await route.continue()
		})
		await page.keyboard.press('ArrowUp')
		await page.keyboard.press('Enter')
		await expect(projects).toHaveText([/Card reader app\s*Opening/])
		release()
		await expect(page).toHaveURL(reader)
		await expect(card(page, 'Screen stays on')).toBeVisible()
		await expect(page).toHaveTitle('Card reader app · opentracker')
		await expect(page.getByText('1 story selected')).toHaveCount(0)
		await expect(list(page)).toHaveCount(0)
		await expect(box(page)).toHaveValue('')
		expect(asked).toBe(1)

		// This board's keys and live updates are its own
		await page.keyboard.press('j')
		await expectOn(page, 'Screen stays on')
		const other = await page.context().newPage()
		await other.goto(reader)
		await waitForHydration(other)
		await other.getByLabel('Add a story to the Icebox').fill('From elsewhere')
		await other.keyboard.press('Enter')
		await expect(card(page, 'From elsewhere')).toBeVisible()
		await expectOn(page, 'Screen stays on')
		await other.close()
		await page.goBack()
		await expect(card(page, 'Card form')).toBeVisible()

		// Failing to load them costs the list its projects, not the page
		await page.route('**/tracker/names', route => route.abort())
		await reloadInPlace(page)
		await open(page)
		await expect(option(page, 'All searches')).toBeVisible()
		await expect(projects).toHaveCount(0)
		// The next time it asks again
		await page.unroute('**/tracker/names')
		await page.keyboard.press('Escape')
		await open(page)
		await expect(projects).toHaveCount(2)
		const guest = await browser.newPage()
		try {
			const res = await guest.request.get('/tracker/names')
			expect(await res.text()).not.toContain('Acme')
		} finally {
			await guest.close()
		}
	})
})

test.describe('Quick keys', () => {
	/** Two presses as a finger makes them, with no wait for the page between. */
	const twice = async (page: Page, first: string, second = first, gap = 80) => {
		await page.keyboard.press(first)
		await page.waitForTimeout(gap)
		await page.keyboard.press(second)
		await page.waitForTimeout(700)
	}

	test('a double press changes one story, not the next one too', async ({ page }) => {
		const { create } = await setup(page)
		await create('Coupon', { state: 'delivered', points: 1 })
		await create('Expiry', { state: 'unstarted', points: 4 })
		await create('Last', { state: 'unstarted', points: 1 })
		await expect(card(page, 'Last')).toBeVisible()
		const sent = saves(page)
		const delivered = (await titles(page, 'current')).slice(0, 2)
		expect([...delivered].sort()).toEqual(['Coupon', 'Refund'])
		await arriveAt(page, delivered[0])
		await page.keyboard.press('Shift')
		await twice(page, 'Shift+A')
		await expect(card(page, delivered[0])).toHaveCount(0)
		await expect(button(page, delivered[1], 'Accept story')).toBeEnabled()
		await expectOn(page, delivered[1])
		expect(sent).toEqual(['transition accept'])

		await arriveAt(page, 'Expiry')
		await page.keyboard.press('Shift')
		await twice(page, 's')
		await expect(button(page, 'Expiry', 'Finish story')).toBeEnabled()
		await expect(button(page, 'Last', 'Start story')).toBeEnabled()
		await expectOn(page, 'Last')
		expect(sent).toEqual(['transition accept', 'transition start'])
		// Once the ring has been there to see, it is the next one's turn
		await page.keyboard.press('s')
		await expect(button(page, 'Last', 'Finish story')).toBeVisible()
	})

	test('f then d in My work does not deliver the next story', async ({ page }) => {
		const { projectId, create } = await setup(page)
		await create('Second', { state: 'finished', points: 1, owners: ['me'] })
		await create('Third', { state: 'started', points: 1 })
		await create('Fourth', { state: 'started', points: 1 })
		await openBoard(page, projectId, '?view=mine')
		const sent = saves(page)
		const order = await page
			.locator('[data-lane] [data-card]')
			.evaluateAll(cards => cards.map(c => (c.getAttribute('aria-label') ?? '').replace('Story: ', '')))
		expect(order).toContain('Second')
		const started = order.filter(title => ['Postcode', 'Third', 'Fourth'].includes(title))
		await arriveAt(page, started[started.length - 1])
		await page.keyboard.press('Shift')
		// Late enough for the server's order to have come and moved the cards again
		await twice(page, 'f', 'd', 250)
		expect(sent).toEqual(['transition finish'])
	})

	test('a slow computer can not end the pause before the ring has been seen', async ({ page }) => {
		const { create } = await setup(page)
		await create('Expiry', { state: 'unstarted', points: 4 })
		await create('Last', { state: 'unstarted', points: 1 })
		await expect(card(page, 'Last')).toBeVisible()
		const sent = saves(page)
		await arriveAt(page, 'Expiry')
		await page.keyboard.press('Shift')
		// The page hangs as the ring moves on, with the second press waiting its turn
		await page.evaluate(() =>
			document.addEventListener(
				'focusin',
				() => {
					const until = performance.now() + 900
					while (performance.now() < until);
				},
				{ once: true },
			),
		)
		await Promise.all([page.keyboard.press('s'), page.waitForTimeout(150).then(() => page.keyboard.press('s'))])
		await page.waitForTimeout(500)
		await expect(button(page, 'Expiry', 'Finish story')).toBeEnabled()
		expect(sent).toEqual(['transition start'])
	})

	test('p, p, p and s, j, s wait for nothing', async ({ page }) => {
		const { create } = await setup(page)
		for (const title of ['Expiry', 'Next', 'Last']) await create(title, { state: 'unstarted', points: 1 })
		await expect(card(page, 'Last')).toBeVisible()
		const sent = saves(page)
		await arriveAt(page, 'Apple')
		await page.keyboard.press('Shift')
		for (const key of ['p', 'p', 'p']) await page.keyboard.press(key)
		await expect.poll(() => titles(page, 'icebox')).toEqual([])
		await expect.poll(() => sent).toEqual(['reorder', 'reorder', 'reorder'])

		await expect(button(page, 'Expiry', 'Start story')).toBeEnabled()
		await arriveAt(page, 'Expiry')
		await page.keyboard.press('Shift')
		for (const key of ['s', 'j', 's']) {
			await page.keyboard.press(key)
			await page.waitForTimeout(80)
		}
		await expect(button(page, 'Expiry', 'Finish story')).toBeVisible()
		await expect(button(page, 'Last', 'Finish story')).toBeVisible()
		await expect(button(page, 'Next', 'Start story')).toBeVisible()
	})
})

test.describe('The list under the search box', () => {
	const box = (page: Page) => page.getByLabel('Search stories')
	const list = (page: Page) => page.getByRole('listbox', { name: 'Results' })
	const option = (page: Page, name: string | RegExp) => list(page).getByRole('option', { name })
	const cmdK = async (page: Page) => page.keyboard.press(`${await commandKey(page)}+k`)

	test('moving through it redraws no card', async ({ page }) => {
		await setup(page)
		// The names of the person's projects come once, and draw the board once
		const named = page.waitForResponse(/\/tracker\/names/)
		await arriveAt(page, 'Postcode')
		await cmdK(page)
		await named
		await expect(list(page).getByRole('option').first()).toBeVisible()
		await page.waitForTimeout(300)
		// React puts a new props object on an element each time it is drawn
		const redrawn = async (act: () => Promise<void>) => {
			await page.evaluate(() => {
				const propsOf = (el: Element) => Object.entries(el).find(([key]) => key.startsWith('__reactProps$'))?.[1]
				const cards = [...document.querySelectorAll('[data-card]')]
				const before = new Map(cards.map(c => [c, propsOf(c)]))
				Object.assign(window, { redrawn: () => cards.filter(c => propsOf(c) !== before.get(c)).length })
			})
			await act()
			return page.evaluate(() => ('redrawn' in window && typeof window.redrawn === 'function' ? Number(window.redrawn()) : -1))
		}
		expect(await redrawn(() => page.keyboard.press('ArrowDown'))).toBe(0)
		expect(await redrawn(() => page.keyboard.press('ArrowDown'))).toBe(0)
		expect(await redrawn(() => option(page, 'Copy link').hover())).toBe(0)
		// That it can tell: closing the list takes the ring off the card
		expect(await redrawn(() => page.keyboard.press('Escape'))).toBeGreaterThan(0)
	})

	test('opening the box never costs what is typed, whatever fails to load', async ({ page, context }) => {
		await signupFreshUser(page)
		await createProject(page, 'Marketing site')
		const projectId = await createProject(page, 'Acme web')
		const typed = page.getByLabel('Add a story to the Icebox')
		await typed.fill('First')
		await page.keyboard.press('Enter')
		await expect(button(page, 'First', 'To backlog')).toBeEnabled()
		await openBoard(page, projectId)
		await page.evaluate(() => document.documentElement.setAttribute('data-not-reloaded', 'yes'))
		await typed.fill('Half a story')
		const kept = async () => {
			await page.waitForTimeout(500)
			await expect(page.locator('html')).toHaveAttribute('data-not-reloaded', 'yes')
			await expect(typed).toHaveValue('Half a story')
			await expect(list(page)).toBeVisible()
			await expect(option(page, /^Marketing site/)).toHaveCount(0)
		}
		// Its code or its data gone, as after a deploy, by mouse and by key
		const names = /tracker[./]names/
		await page.route(names, route => route.fulfill({ status: 404, body: 'Not found' }))
		await box(page).click()
		await kept()
		await page.keyboard.press('Escape')
		await cmdK(page)
		await kept()
		await page.keyboard.press('Escape')
		await page.unroute(names)

		await context.setOffline(true)
		await box(page).click()
		await kept()
		await page.keyboard.press('Escape')
		await context.setOffline(false)

		await cmdK(page)
		await expect(option(page, /^Marketing site/)).toBeVisible()
		await expect(typed).toHaveValue('Half a story')
	})

	test('stays shut while a list in the story is open', async ({ page }) => {
		await setup(page)
		await card(page, 'Postcode').click(ON_TITLE)
		await card(page, 'Postcode').getByRole('combobox', { name: 'State', exact: true }).focus()
		await page.keyboard.press('Enter')
		await expect(page.getByRole('option', { name: 'Started' })).toBeFocused()
		await cmdK(page)
		await page.waitForTimeout(300)
		await expect(page.locator('form[role="search"] [role="listbox"]')).toHaveCount(0)
		await expect(page.getByRole('option', { name: 'Started' })).toBeFocused()
		await page.keyboard.press('Escape')
		await cmdK(page)
		await expect(box(page)).toBeFocused()
		await expect(list(page)).toBeVisible()
	})

	test('Enter waits for the answer, and more typing calls it off', async ({ page }) => {
		const { projectId } = await setup(page)
		let release = () => {}
		let held = new Promise<void>(resolve => (release = resolve))
		await page.route(/\/search\.data\?/, async route => {
			await held
			await route.continue().catch(() => {})
		})
		await box(page).fill('gift')
		await page.keyboard.press('Enter')
		await page.waitForTimeout(400)
		await expect(page).toHaveURL(`/tracker/${projectId}`)
		await expect(box(page)).toHaveValue('gift')
		release()
		await expect(card(page, 'Gift').getByLabel('Story title')).toBeVisible()
		await expect(page).toHaveURL(/\?story=6$/)
		await page.keyboard.press('Escape')
		await expect(page).toHaveURL(`/tracker/${projectId}`)

		// Typed on, or moved in the list, it no longer opens anything by itself
		held = new Promise<void>(resolve => (release = resolve))
		await box(page).fill('dark')
		await page.keyboard.press('Enter')
		await box(page).fill('apple')
		release()
		await expect(option(page, /TR-/)).toHaveText([/Apple/])
		held = new Promise<void>(resolve => (release = resolve))
		await box(page).fill('add')
		await page.keyboard.press('Enter')
		await page.keyboard.press('ArrowDown')
		release()
		await expect(page.locator('form[role="search"] p[role="status"]')).toHaveText('No stories match add')
		await page.waitForTimeout(200)
		await expect(page.getByRole('dialog')).toHaveCount(0)
		await expect(page).toHaveURL(`/tracker/${projectId}`)
	})

	test('the mouse lights nothing for Enter, and does not call off one that waits', async ({ page }) => {
		const { create } = await setup(page)
		await create('Final check')
		await expect(card(page, 'Final check')).toBeVisible()
		const sent = saves(page)
		const said: string[] = []
		page.on('console', m => {
			if (m.type() === 'error') said.push(m.text())
		})
		await arriveAt(page, 'Postcode')
		await cmdK(page)
		await option(page, /^Finish/).hover()
		await page.keyboard.press('Enter')
		await expect(list(page)).toBeVisible()
		await expect(list(page).locator('[aria-selected="true"]')).toHaveCount(0)

		let release = () => {}
		const held = new Promise<void>(resolve => (release = resolve))
		await page.route(/\/search\.data\?/, async route => {
			await held
			await route.continue()
		})
		await box(page).fill('fin')
		await page.keyboard.press('Enter')
		await page.mouse.move(700, 600)
		await option(page, /^Finish/).hover()
		release()
		await expect(card(page, 'Final check').getByLabel('Story title')).toBeVisible()
		expect(sent).toEqual([])
		// React has nothing to say about opening it from there
		expect(said).toEqual([])
	})

	test('Enter is called off when the text changes or the box is left just as the answer comes', async ({ page }) => {
		const { projectId } = await setup(page)
		for (const how of ['type', 'leave'] as const) {
			let release = () => {}
			const held = new Promise<void>(resolve => (release = resolve))
			await page.route(/\/search\.data\?.*q=gift/, async route => {
				await held
				await route.continue()
			})
			await box(page).fill('gift')
			await page.keyboard.press('Enter')
			// At the first sight of the answer, before the story can open
			await page.evaluate(how => {
				const input = document.querySelector<HTMLInputElement>('[aria-label="Search stories"]')
				const seen = new MutationObserver(() => {
					if (!input || !document.querySelector('form[role="search"] [role="group"][aria-label="Stories"]')) return
					seen.disconnect()
					if (how === 'leave') return input.blur()
					Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(input, 'gifts')
					input.dispatchEvent(new Event('input', { bubbles: true }))
				})
				seen.observe(document.body, { childList: true, subtree: true })
			}, how)
			release()
			await expect(box(page)).toHaveValue(how === 'type' ? 'gifts' : 'gift')
			await page.waitForTimeout(700)
			await expect(page).toHaveURL(`/tracker/${projectId}`)
			await expect(card(page, 'Gift').getByLabel('Story title')).toHaveCount(0)
			await page.unroute(/\/search\.data\?.*q=gift/)
			await page.getByRole('button', { name: 'Clear search' }).click()
		}
	})

	test('a click on another project calls off the Enter that waits', async ({ page }) => {
		await signupFreshUser(page)
		const other = await createProject(page, 'Marketing site')
		const projectId = await createProject(page, 'Acme web')
		await page.getByLabel('Add a story to the Icebox').fill('Market stall')
		await page.keyboard.press('Enter')
		await expect(button(page, 'Market stall', 'To backlog')).toBeEnabled()
		await openBoard(page, projectId)
		const hold = async (url: RegExp) => {
			let release = () => {}
			const held = new Promise<void>(resolve => (release = resolve))
			await page.route(url, async route => {
				await held
				await route.continue().catch(() => {})
			})
			return () => release()
		}
		const answer = await hold(/\/search\.data\?/)
		const board = await hold(new RegExp(`/tracker/${other}\\.data`))
		await box(page).fill('mark')
		await expect(option(page, /^Marketing site/)).toBeVisible()
		await page.keyboard.press('Enter')
		await option(page, /^Marketing site/).click()
		await expect(option(page, /^Marketing site/)).toHaveText(/Opening$/)
		answer()
		await expect(option(page, /Market stall/)).toBeVisible()
		await page.waitForTimeout(400)
		await expect(page).toHaveURL(`/tracker/${projectId}`)
		await expect(card(page, 'Market stall').getByLabel('Story title')).toHaveCount(0)
		board()
		await expect(page).toHaveURL(`/tracker/${other}`)
	})

	test('a search that fails keeps the text, says so, and Enter tries again', async ({ page }) => {
		const { projectId } = await setup(page)
		await page.route(/\/search\.data\?/, route => route.abort())
		await box(page).fill('gift')
		await page.keyboard.press('Enter')
		const said = page.locator('form[role="search"] p[role="status"]')
		await expect(said).toHaveText('The search did not work. Try again.')
		await expect(box(page)).toHaveValue('gift')
		await expect(page).toHaveURL(`/tracker/${projectId}`)
		await page.unroute(/\/search\.data\?/)
		await page.keyboard.press('Enter')
		await expect(card(page, 'Gift').getByLabel('Story title')).toBeVisible()
	})

	test('offers no story action over the results page, where it could do nothing', async ({ page }) => {
		await setup(page)
		await arriveAt(page, 'Postcode')
		await cmdK(page)
		await page.keyboard.type('re')
		await option(page, /^All \d+ stories$/).click()
		await expect(page.getByRole('region', { name: 'Search results' })).toBeVisible()
		await box(page).fill('fin')
		await page.waitForTimeout(500)
		await expect(option(page, /^Finish/)).toHaveCount(0)
	})

	test('opens from the reject box and keeps the reason', async ({ page }) => {
		await setup(page)
		await arriveAt(page, 'Refund')
		await page.keyboard.press('Shift')
		await page.keyboard.press('r')
		const reason = card(page, 'Refund').getByLabel('Reason for rejecting')
		await page.keyboard.type('Wrong amount')
		await cmdK(page)
		await expect(box(page)).toBeFocused()
		// Its buttons are gone while the reason is asked for
		await expect(option(page, /^Copy TR-1/)).toBeVisible()
		await expect(option(page, /^(Accept|Reject)/)).toHaveCount(0)
		await page.keyboard.press('Escape')
		await expect(reason).toHaveValue('Wrong amount')
		await expect(reason).toBeFocused()
		await page.keyboard.press('Enter')
		await expect(button(page, 'Refund', 'Restart story')).toBeVisible()
	})
})

test.describe('What arms a story', () => {
	const box = (page: Page) => page.getByLabel('Search stories')
	const option = (page: Page, name: string | RegExp) => page.getByRole('option', { name })
	const opened = async (page: Page) => {
		await card(page, 'Refund').click(ON_TITLE)
		await expect(card(page, 'Refund').getByLabel('Story title')).toBeVisible()
	}
	const inRefund = (page: Page, name: string) => card(page, 'Refund').getByRole('button', { name, exact: true })
	/** The browser gives the focus back to what had it when its window comes to the front. Nothing headless can lose its window. */
	const leaveAndReturn = (page: Page) =>
		page.evaluate(() => {
			document.activeElement?.dispatchEvent(new FocusEvent('blur'))
			document.activeElement?.dispatchEvent(new FocusEvent('focusin', { bubbles: true }))
		})

	const byMouse: Record<string, (page: Page) => Promise<unknown>> = {
		opened: opened,
		'opened and shut': async page => {
			await opened(page)
			await inRefund(page, 'Collapse story').click()
		},
		'its checkbox': page => card(page, 'Refund').getByRole('checkbox', { name: 'Select story' }).click(),
		'a comment typed, then shut': async page => {
			await opened(page)
			await card(page, 'Refund').getByLabel('New comment').click()
			await page.keyboard.type('hello jk')
			await inRefund(page, 'Collapse story').click()
		},
		'a reason typed, then cancelled': async page => {
			await inRefund(page, 'Reject story').click()
			await page.keyboard.type('bad')
			await inRefund(page, 'Cancel reject').click()
		},
		'a search typed, its result clicked': async page => {
			await box(page).click()
			await page.keyboard.type('refund')
			await option(page, /TR-1/).click()
			await expect(card(page, 'Refund').getByLabel('Story title')).toBeVisible()
		},
		'an action clicked in the list': async page => {
			await opened(page)
			await box(page).click()
			await option(page, /^Copy TR-1/).click()
		},
		'an action found by typing, then clicked': async page => {
			await opened(page)
			await box(page).click()
			await page.keyboard.type('copy')
			await option(page, /^Copy TR-1/).click()
		},
		'the shortcuts opened and shut': async page => {
			await opened(page)
			await page.getByRole('button', { name: 'Shortcuts ?' }).click()
			await page.getByRole('dialog').getByRole('button', { name: 'Close' }).click()
		},
		'reached by key, then clicked': async page => {
			await page.keyboard.press('j')
			await expectOn(page, 'Refund')
			await opened(page)
		},
		'by key first, then a search result clicked': async page => {
			await page.keyboard.press('j')
			await page.keyboard.press('j')
			await box(page).click()
			await page.keyboard.type('refund')
			await option(page, /TR-1/).click()
			await expect(card(page, 'Refund').getByLabel('Story title')).toBeVisible()
		},
		'by key first, then an action clicked': async page => {
			await page.keyboard.press('j')
			await page.keyboard.press('ArrowDown')
			await opened(page)
			await box(page).click()
			await option(page, /^Copy TR-1/).click()
		},
		'scrolled with the arrows, the window left and back': async page => {
			await opened(page)
			await page.keyboard.press('ArrowDown')
			await leaveAndReturn(page)
		},
		'the window left and back': async page => {
			await opened(page)
			await page.keyboard.press('Shift')
			await leaveAndReturn(page)
		},
		'the window left with Cmd+Tab and back': async page => {
			await opened(page)
			await page.keyboard.press('Meta+Tab')
			await leaveAndReturn(page)
		},
	}
	test('no way there by mouse', async ({ page }) => {
		test.setTimeout(120_000)
		const { projectId } = await setup(page)
		const sent = saves(page)
		for (const [name, go] of Object.entries(byMouse))
			await test.step(name, async () => {
				await openBoard(page, projectId)
				await go(page)
				await page.waitForTimeout(300)
				for (const key of ['Shift', 'x', 'Shift+A']) await page.keyboard.press(key)
				await page.waitForTimeout(200)
				expect(await ringed(page), name).toEqual([])
				expect(sent, name).toEqual([])
				await expect(card(page, 'Refund')).toBeVisible()
			})
	})

	test('the focus without the ring has a mark of its own, and a click alone has none', async ({ page }) => {
		const { projectId, update } = await setup(page)
		await update('Reminder', { state: 'accepted' })
		await openBoard(page, projectId)
		await page.getByRole('button', { name: 'Show 1 accepted story' }).click()
		const marked = (title: string) =>
			card(page, title).evaluate(c => {
				const { outlineStyle, outlineWidth } = getComputedStyle(c)
				return outlineStyle === 'none' ? 'none' : `${outlineStyle} ${outlineWidth}`
			})
		// Accepted, delivered, started and in the icebox
		for (const title of ['Reminder', 'Refund', 'Postcode', 'Apple']) {
			// Reached by neither key nor mouse, as a screen reader may do it
			await page.evaluate(() => {
				if (document.activeElement instanceof HTMLElement) document.activeElement.blur()
			})
			await page.mouse.click(1000, 700)
			await page.keyboard.press('Shift')
			await card(page, title).evaluate(c => c.focus())
			if (await card(page, title).evaluate(c => c.matches(':focus-visible')))
				expect(await marked(title), title).toBe('dashed 1px')
			expect(await ringed(page), title).toEqual([])
			await arriveAt(page, title)
			expect(await marked(title), title).toBe('solid 2px')
		}
		await card(page, 'Postcode').click(ON_TITLE)
		await expect(card(page, 'Postcode').getByLabel('Story title')).toBeVisible()
		await expect.poll(() => marked('Postcode')).toBe('none')
	})

	const byKey: Record<string, (page: Page) => Promise<unknown>> = {
		j: page => page.keyboard.press('j'),
		'j and k after a click': async page => {
			await opened(page)
			await page.keyboard.press('j')
			await page.keyboard.press('k')
		},
		'Tab after a click': async page => {
			await page.getByLabel('Add a story to Current').click()
			for (let i = 0; i < 6 && (await ringed(page)).length === 0; i++) await page.keyboard.press('Tab')
		},
		'Shift+Tab after a click': async page => {
			await page.getByLabel('Add a story to Current').click()
			for (let i = 0; i < 15 && (await ringed(page))[0] !== 'Postcode'; i++) await page.keyboard.press('Tab')
			await expectOn(page, 'Postcode')
			for (let i = 0; i < 6 && (await ringed(page))[0] !== 'Refund'; i++) await page.keyboard.press('Shift+Tab')
		},
		'Esc shuts it': async page => {
			await opened(page)
			await inRefund(page, 'Collapse story').focus()
			await page.keyboard.press('Escape')
		},
		'Esc leaves the search box': async page => {
			await page.keyboard.press('j')
			await page.keyboard.press('/')
			await page.keyboard.press('Escape')
		},
		'Esc leaves the reject box': async page => {
			await page.keyboard.press('j')
			await page.keyboard.press('r')
			await page.keyboard.press('Escape')
		},
		'Esc shuts the shortcuts': async page => {
			await page.keyboard.press('j')
			await page.keyboard.press('?')
			await expect(page.getByRole('dialog')).toBeVisible()
			await page.keyboard.press('Escape')
			await expect(page.getByRole('dialog')).toHaveCount(0)
		},
		'Enter on a story in the list': async page => {
			await box(page).click()
			await page.keyboard.type('refund')
			await expect(option(page, /TR-1/)).toBeVisible()
			await page.keyboard.press('Enter')
			await expect(card(page, 'Refund').getByLabel('Story title')).toBeVisible()
		},
		'Enter on an action in the list': async page => {
			await opened(page)
			await box(page).click()
			await page.keyboard.type('copy')
			await page.keyboard.press('ArrowDown')
			await page.keyboard.press('Enter')
		},
		'the window left and back': async page => {
			await page.keyboard.press('j')
			await leaveAndReturn(page)
		},
	}
	test('every way there by key', async ({ page }) => {
		test.setTimeout(120_000)
		const { projectId } = await setup(page)
		const sent = saves(page)
		for (const [name, go] of Object.entries(byKey))
			await test.step(name, async () => {
				sent.length = 0
				await openBoard(page, projectId)
				await go(page)
				await expect.poll(() => ringed(page), name).toEqual(['Refund'])
				// Opens the box that asks why, and sends nothing
				await page.keyboard.press('r')
				await expect(card(page, 'Refund').getByLabel('Reason for rejecting'), name).toBeFocused()
				expect(sent, name).toEqual([])
			})
	})
})
