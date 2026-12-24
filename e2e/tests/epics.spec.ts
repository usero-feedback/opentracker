import { test, expect, type Locator, type Page } from '@playwright/test'
import { boardActionSaved, createProject, errorToast, signupFreshUser, waitForHydration } from '../utils/fixtures'

const story = (page: Page, title: string): Locator => page.getByRole('button', { name: `Story: ${title}` })
const epic = (page: Page, name: string): Locator => page.getByRole('listitem', { name, exact: true })
const epicOrder = (page: Page) => page.getByTestId('epic').evaluateAll(rows => rows.map(r => r.getAttribute('aria-label')))

// Phones open the sidebar in a drawer
async function openView(page: Page, name: string) {
	const menu = page.getByRole('button', { name: 'Open navigation menu' })
	if (await menu.isVisible()) await menu.click()
	await page
		.getByRole('button', { name: new RegExp(`^${name}`) })
		.filter({ visible: true })
		.first()
		.click()
}

async function addEpic(page: Page, name: string) {
	const saved = boardActionSaved(page, 'createEpic')
	await page.getByRole('textbox', { name: 'New epic' }).fill(name)
	await page.keyboard.press('Enter')
	await saved
	await expect(epic(page, name)).toBeVisible()
	await expect(page.getByRole('textbox', { name: 'New epic' })).toHaveValue('')
}

// How solid an element's background is, 0 to 1, read from the colour painted on a canvas
const opacityOf = (locator: Locator): Promise<number> =>
	locator.evaluate(el => {
		const context = document.createElement('canvas').getContext('2d')
		if (!context) throw new Error('no canvas')
		context.fillStyle = getComputedStyle(el).backgroundColor
		context.fillRect(0, 0, 1, 1)
		return context.getImageData(0, 0, 1, 1).data[3] / 255
	})

async function act(page: Page, type: string, run: () => Promise<void>) {
	const saved = boardActionSaved(page, type)
	await run()
	await saved
}

test.describe('Epics', () => {
	test('an epic gathers the stories with its label, moves on accept, and can be renamed, reordered and deleted', async ({
		page,
	}) => {
		test.setTimeout(120_000)
		await signupFreshUser(page)
		await createProject(page, 'Epic board')
		await waitForHydration(page)
		await page.getByRole('textbox', { name: 'Add a story to the Icebox' }).fill('Charge tax')
		await act(page, 'create', () => page.keyboard.press('Enter'))

		// An empty panel is one input
		await openView(page, 'Epics')
		await expect(page.getByRole('textbox', { name: 'New epic' })).toBeFocused()
		await addEpic(page, 'Billing')
		await addEpic(page, 'Onboarding')
		await expect(page.getByRole('button', { name: /^Epics/ }).first()).toContainText('2')

		// The same name is refused and stays in the box
		await page.getByRole('textbox', { name: 'New epic' }).fill('billing')
		await page.keyboard.press('Enter')
		await expect(errorToast(page, 'There is already an epic called "Billing".')).toHaveCount(1)
		await expect(page.getByRole('textbox', { name: 'New epic' })).toHaveValue('billing')

		// Its label goes on a story, with the epic mark
		await openView(page, 'Board')
		const card = story(page, 'Charge tax')
		await act(page, 'update', () => card.getByRole('button', { name: 'Estimate 2 points' }).click())
		await card.getByText('Charge tax', { exact: true }).click()
		await card.getByRole('button', { name: 'Add label' }).click()
		await card.getByRole('combobox', { name: 'Add label' }).fill('bill')
		await act(page, 'addLabel', () => card.getByRole('option', { name: 'Billing' }).click())
		await expect(card.getByRole('img', { name: 'Epic' }).first()).toBeVisible()
		await page.keyboard.press('Escape')
		await page.keyboard.press('Escape')

		await openView(page, 'Epics')
		const billing = epic(page, 'Billing')
		await expect(billing).toContainText('0 of 2 pts')
		await expect(billing).toContainText('0 of 1 story done')
		const projection = billing.getByTestId('epic-date')
		await expect(projection).toHaveText('1 in Icebox')
		await expect(epic(page, 'Onboarding').getByTestId('epic-date')).toHaveCount(0)
		await billing.getByRole('button', { name: 'Open Billing' }).click()
		await expect(page).toHaveURL(/[?&]epic=/)

		// Work the story from inside the epic; accepting it fills the bar
		const inEpic = billing.getByRole('button', { name: 'Story: Charge tax' })
		await act(page, 'reorder', () => inEpic.getByRole('button', { name: 'To backlog' }).click())
		await expect(
			billing.getByRole('region', { name: 'Current / Backlog' }).getByRole('button', { name: 'Story: Charge tax' }),
		).toBeFocused()
		await expect(projection).toHaveText(/^\d{1,2} [A-Z][a-z]+\s*$/)
		await act(page, 'transition', () => inEpic.getByRole('button', { name: 'Start story' }).click())
		await expect(billing).toContainText('1 in progress')
		// Nothing accepted yet, so the bar must not look full
		const bar = billing.getByTestId('epic-bar')
		await expect(bar.getByTestId('epic-bar-accepted')).toHaveCSS('width', '0px')
		await expect.poll(() => opacityOf(bar.getByTestId('epic-bar-in-progress'))).toBeLessThanOrEqual(0.4)
		await act(page, 'transition', () => inEpic.getByRole('button', { name: 'Finish story' }).click())
		await act(page, 'transition', () => inEpic.getByRole('button', { name: 'Deliver story' }).click())
		await act(page, 'transition', () => inEpic.getByRole('button', { name: 'Accept story' }).click())
		await expect(billing).toContainText('2 of 2 pts')
		await expect(billing).toContainText('1 of 1 story done')
		await expect(projection).toHaveCount(0)
		await expect(billing.getByRole('region', { name: 'Done' }).getByRole('button', { name: 'Story: Charge tax' })).toBeVisible()

		// A link to the open epic opens it, accepted stories included
		await page.reload()
		await waitForHydration(page)
		await expect(epic(page, 'Billing').getByRole('button', { name: 'Story: Charge tax' })).toBeVisible()

		// Renaming renames the label on its stories
		await page.getByRole('textbox', { name: 'Epic name' }).fill('Payments')
		await act(page, 'updateEpic', () => page.keyboard.press('Enter'))
		const payments = epic(page, 'Payments')
		await expect(payments.getByRole('button', { name: 'Story: Charge tax' })).toContainText('Payments')
		await payments.getByRole('button', { name: 'Close Payments' }).click()

		// Drag Onboarding above it, then back with the keyboard
		expect(await epicOrder(page)).toEqual(['Payments', 'Onboarding'])
		const from = await epic(page, 'Onboarding').boundingBox()
		const to = await payments.boundingBox()
		if (!from || !to) throw new Error('epics are not on screen')
		await page.mouse.move(from.x + 120, from.y + from.height / 2)
		await page.mouse.down()
		await page.mouse.move(from.x + 120, from.y, { steps: 4 })
		await act(page, 'updateEpic', async () => {
			await page.mouse.move(to.x + 120, to.y + 4, { steps: 8 })
			await page.mouse.up()
		})
		expect(await epicOrder(page)).toEqual(['Onboarding', 'Payments'])
		await page.reload()
		await waitForHydration(page)
		await openView(page, 'Epics')
		expect(await epicOrder(page)).toEqual(['Onboarding', 'Payments'])

		const handle = page.getByRole('button', { name: 'Move Payments' })
		await handle.focus()
		await page.keyboard.press('Space')
		await expect(handle).toHaveAttribute('aria-pressed', 'true')
		await page.waitForTimeout(100)
		await page.keyboard.press('ArrowUp')
		await page.waitForTimeout(300)
		await act(page, 'updateEpic', () => page.keyboard.press('Space'))
		expect(await epicOrder(page)).toEqual(['Payments', 'Onboarding'])

		// Deleting keeps the label on the story
		await payments.getByRole('button', { name: 'Open Payments' }).click()
		page.once('dialog', dialog => void dialog.accept())
		await act(page, 'deleteEpic', () => payments.getByRole('button', { name: 'Delete epic' }).click())
		await expect(payments).toHaveCount(0)
		await openView(page, 'Done')
		await expect(story(page, 'Charge tax')).toContainText('Payments')
		await expect(story(page, 'Charge tax').getByRole('img', { name: 'Epic' })).toHaveCount(0)
	})

	test('an epic picked up by keyboard goes back when you turn to the mouse or a field', async ({ page }) => {
		await signupFreshUser(page)
		await createProject(page, 'Put back')
		await waitForHydration(page)
		await openView(page, 'Epics')
		for (const name of ['First', 'Second', 'Third']) await addEpic(page, name)
		let saves = 0
		page.on('request', r => {
			if (r.method() === 'POST' && (r.postData() ?? '').includes('updateEpic')) saves++
		})
		const handle = page.getByRole('button', { name: 'Move First' })
		const pickUp = async () => {
			await handle.focus()
			await page.keyboard.press('Space')
			await expect(handle).toHaveAttribute('aria-pressed', 'true')
			await page.waitForTimeout(100)
			await page.keyboard.press('ArrowDown')
			await page.waitForTimeout(300)
		}

		await pickUp()
		const field = page.getByRole('textbox', { name: 'New epic' })
		await field.click()
		await page.keyboard.type('a b')
		await expect(field).toHaveValue('a b')
		await expect(field).toBeFocused()
		await expect(handle).not.toHaveAttribute('aria-pressed', 'true')

		await pickUp()
		await page.getByRole('button', { name: 'Open Third' }).click()
		await expect(page.getByRole('button', { name: 'Close Third' })).toBeVisible()
		await expect(handle).not.toHaveAttribute('aria-pressed', 'true')

		// Dropped or put back by keyboard, its handle keeps the focus
		await pickUp()
		await page.keyboard.press('Escape')
		await expect(handle).toBeFocused()
		expect(saves).toBe(0)
		expect(await epicOrder(page)).toEqual(['First', 'Second', 'Third'])
		await pickUp()
		await act(page, 'updateEpic', () => page.keyboard.press('Space'))
		expect(await epicOrder(page)).toEqual(['Second', 'First', 'Third'])
		await expect(handle).toBeFocused()
	})

	test('a refused reorder says so and puts the order back', async ({ page }) => {
		await signupFreshUser(page)
		await createProject(page, 'Refused')
		await waitForHydration(page)
		await openView(page, 'Epics')
		await addEpic(page, 'First')
		await addEpic(page, 'Second')
		// Names an epic that isn't there, as when someone else has just deleted it
		await page.route('**/tracker/**', route => {
			const body = route.request().postData() ?? ''
			return body.includes('updateEpic')
				? route.continue({ postData: body.replace(/(%22epicId%22%3A%22)[^%]+/, '$1gone') })
				: route.fallback()
		})
		const handle = page.getByRole('button', { name: 'Move Second' })
		await handle.focus()
		await page.keyboard.press('Space')
		await expect(handle).toHaveAttribute('aria-pressed', 'true')
		await page.waitForTimeout(100)
		await page.keyboard.press('ArrowUp')
		await page.waitForTimeout(300)
		await page.keyboard.press('Space')
		await expect(errorToast(page, 'Epic not found')).toHaveCount(1)
		await expect.poll(() => epicOrder(page)).toEqual(['First', 'Second'])
	})

	test('a visitor reads epics at phone width and can change nothing', async ({ page, browser }) => {
		test.setTimeout(90_000)
		await signupFreshUser(page)
		const projectId = await createProject(page, 'Open epics')
		await waitForHydration(page)
		await openView(page, 'Epics')
		await addEpic(page, 'Roadmap')
		await page.getByRole('button', { name: /^Sharing/ }).click()
		await act(page, 'setPublic', () => page.getByRole('switch', { name: 'Public project' }).click())

		const context = await browser.newContext({
			baseURL: test.info().project.use.baseURL,
			viewport: { width: 390, height: 844 },
		})
		try {
			const guest = await context.newPage()
			await guest.goto(`/tracker/${projectId}`)
			await waitForHydration(guest)
			await openView(guest, 'Epics')
			const row = epic(guest, 'Roadmap')
			await expect(row).toContainText('No stories')
			await expect(guest.getByRole('textbox', { name: 'New epic' })).toHaveCount(0)
			await expect(row.getByRole('button', { name: 'Move Roadmap' })).toHaveCount(0)
			await row.getByRole('button', { name: 'Open Roadmap' }).click()
			await expect(row.getByRole('button', { name: 'Close Roadmap' })).toBeVisible()
			await expect(guest.getByRole('textbox', { name: 'Epic name' })).toHaveCount(0)
			await expect(row.getByRole('button', { name: 'Delete epic' })).toHaveCount(0)
			expect(await guest.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)

			// An open board follows the owner's changes
			await page.keyboard.press('Escape')
			await addEpic(page, 'Second')
			await expect(epic(guest, 'Second')).toBeVisible({ timeout: 10_000 })
		} finally {
			await context.close()
		}
	})
})
