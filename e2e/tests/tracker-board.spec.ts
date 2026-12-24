import { test, expect, type Locator, type Page } from '@playwright/test'
import {
	boardActionSaved,
	clipboardText,
	createApiKey,
	createProject,
	mcp,
	signupFreshUser,
	waitForHydration,
} from '../utils/fixtures'

type StoryType = 'Feature' | 'Bug' | 'Chore'

// Story cards are role=button with aria-label "Story: <title>"; state buttons live inside the card
const story = (page: Page, title: string): Locator => page.getByRole('button', { name: `Story: ${title}` })

type Column = 'Current' | 'Icebox'

async function addStory(page: Page, title: string, options: { type?: StoryType; description?: string; to?: Column } = {}) {
	const to = options.to ?? 'Icebox'
	await page.locator(`[aria-label="Add story to ${to}"]:visible`).first().click()
	const dialog = page.getByRole('dialog', { name: 'Add Story' })
	await expect(dialog).toBeVisible()
	await dialog.locator('#title').fill(title)
	if (options.description) await dialog.locator('#description').fill(options.description)
	if (options.type) {
		await dialog.getByRole('combobox').filter({ hasText: 'Feature' }).click()
		await page.getByRole('option', { name: options.type }).click()
	}
	const done = boardActionSaved(page, 'create')
	await dialog.getByRole('button', { name: `Add to ${to}` }).click()
	await done
	await expect(dialog).toBeHidden()
	await expect(story(page, title)).toBeVisible()
}

// Clicking the title text expands the card; the state buttons stop propagation
async function expandStory(page: Page, title: string): Promise<Locator> {
	const card = story(page, title)
	await card.getByText(title, { exact: true }).click()
	await expect(card.getByLabel('Story title')).toBeVisible()
	return card
}

// Waits for the POST and its revalidation so the next click sees the saved state
async function transition(page: Page, title: string, action: string) {
	// An unestimated feature shows 1 2 4 8 until it has points, as in Tracker
	const estimate = story(page, title).getByRole('button', { name: 'Estimate 1 point' })
	if (action === 'Start' && (await estimate.isVisible())) {
		await estimate.click()
		await expect(estimate).toBeHidden()
	}
	const button = story(page, title).getByRole('button', { name: `${action} story` })
	const done = boardActionSaved(page, 'transition')
	await button.click()
	await done
	await expect(button).toBeHidden()
}

test.describe('Tracker board', () => {
	// Fresh user per test so the board starts empty and the shared account does not pile up projects
	test.beforeEach(async ({ page }) => {
		await signupFreshUser(page)
		await createProject(page, `Tracker Test ${Date.now()}`)
		await waitForHydration(page)
		await expect(page.getByText('Icebox', { exact: true }).first()).toBeVisible()
	})

	test.describe('story state transitions', () => {
		test('start shows Finish', async ({ page }) => {
			const title = `Start Test ${Date.now()}`
			await addStory(page, title)
			await transition(page, title, 'Start')
			await expect(story(page, title).getByRole('button', { name: 'Finish story' })).toBeVisible()
			// Presence is for agents; a person's start adds nothing to the card
			await expect(story(page, title).getByTestId('started-by')).toHaveCount(0)
		})

		test('finish shows Deliver', async ({ page }) => {
			const title = `Finish Test ${Date.now()}`
			await addStory(page, title)
			await transition(page, title, 'Start')
			await transition(page, title, 'Finish')
			await expect(story(page, title).getByRole('button', { name: 'Deliver story' })).toBeVisible()
		})

		test('deliver shows Accept and Reject', async ({ page }) => {
			const title = `Deliver Test ${Date.now()}`
			await addStory(page, title)
			await transition(page, title, 'Start')
			await transition(page, title, 'Finish')
			await transition(page, title, 'Deliver')
			await expect(story(page, title).getByRole('button', { name: 'Accept story' })).toBeVisible()
			await expect(story(page, title).getByRole('button', { name: 'Reject story' })).toBeVisible()
		})

		test('accept moves the story to Done', async ({ page }) => {
			const title = `Accept Test ${Date.now()}`
			await addStory(page, title)
			await transition(page, title, 'Start')
			await transition(page, title, 'Finish')
			await transition(page, title, 'Deliver')
			await transition(page, title, 'Accept')
			await expect(story(page, title)).toBeHidden()
			const done = page.getByRole('button', { name: /^Done/ })
			await expect(done).toHaveText(/Done\s*1/)
			await done.click()
			await expect(story(page, title)).toBeVisible()
			await expect(story(page, title).getByRole('button', { name: /story$/ })).toHaveCount(0)
		})

		test('reject shows Restart', async ({ page }) => {
			const title = `Reject Test ${Date.now()}`
			await addStory(page, title)
			await transition(page, title, 'Start')
			await transition(page, title, 'Finish')
			await transition(page, title, 'Deliver')
			// Reject asks for an optional reason; Enter on an empty one rejects without it
			await story(page, title).getByRole('button', { name: 'Reject story' }).click()
			const done = boardActionSaved(page, 'transition')
			await page.getByLabel('Reason for rejecting').press('Enter')
			await done
			await expect(story(page, title).getByRole('button', { name: 'Restart story' })).toBeVisible()
		})

		test('a double click on Finish sends one transition', async ({ page }) => {
			const title = `Double Click ${Date.now()}`
			await addStory(page, title)
			await transition(page, title, 'Start')
			let posts = 0
			page.on('request', r => {
				if (r.method() === 'POST' && (r.postData() ?? '').includes('%22transition%22')) posts++
			})
			const done = boardActionSaved(page, 'transition')
			// Both clicks in one task, before React can render the disabled button
			await story(page, title)
				.getByRole('button', { name: 'Finish story' })
				.evaluate(el => {
					;(el as HTMLButtonElement).click()
					;(el as HTMLButtonElement).click()
				})
			await done
			await expect(story(page, title).getByRole('button', { name: 'Deliver story' })).toBeEnabled()
			expect(posts).toBe(1)
			await expect(page.getByText('Invalid transition')).toHaveCount(0)
		})

		test('an unestimated feature is estimated before it can start', async ({ page }) => {
			const title = `Estimate ${Date.now()}`
			await addStory(page, title)
			const card = story(page, title)
			await expect(card.getByRole('button', { name: 'Start story' })).toHaveCount(0)
			await expect(card.getByRole('group', { name: 'Estimate' })).toBeVisible()

			await card.getByRole('button', { name: 'Estimate 2 points' }).click()
			await expect(card.getByRole('button', { name: 'Start story' })).toBeVisible()
			await expect(card.getByRole('group', { name: 'Estimate' })).toHaveCount(0)

			// Bugs and chores carry no estimate requirement
			const bug = `Bug start ${Date.now()}`
			await addStory(page, bug, { type: 'Bug' })
			await expect(story(page, bug).getByRole('button', { name: 'Start story' })).toBeVisible()
		})
	})

	test.describe('story types', () => {
		test('feature with a description lands in the icebox', async ({ page }) => {
			const title = `Feature ${Date.now()}`
			await addStory(page, title, { description: 'This is a test feature story' })
			const card = await expandStory(page, title)
			await expect(card.getByText('This is a test feature story')).toBeVisible()
		})

		test('bug keeps its type after creation', async ({ page }) => {
			const title = `Bug ${Date.now()}`
			await addStory(page, title, { type: 'Bug' })
			const card = await expandStory(page, title)
			await expect(card.getByRole('combobox').filter({ hasText: 'Bug' })).toBeVisible()
		})

		test('chore takes no points in the dialog until the project estimates them', async ({ page }) => {
			const title = `Chore ${Date.now()}`
			await page.locator('[aria-label="Add story to Icebox"]:visible').first().click()
			const dialog = page.getByRole('dialog', { name: 'Add Story' })
			await dialog.locator('#title').fill(title)
			await expect(dialog.getByRole('combobox').filter({ hasText: 'Unestimated' })).toBeVisible()
			await dialog.getByRole('combobox').filter({ hasText: 'Feature' }).click()
			await page.getByRole('option', { name: 'Chore' }).click()
			await expect(dialog.getByRole('combobox').filter({ hasText: 'Unestimated' })).toHaveCount(0)
			await dialog.getByRole('button', { name: 'Add to Icebox' }).click()
			await expect(story(page, title)).toBeVisible()
		})
	})

	test.describe('story management', () => {
		test('edit title and description, persisted across reload', async ({ page }) => {
			const original = `Original ${Date.now()}`
			const updated = `Updated ${Date.now()}`
			await addStory(page, original)
			const card = await expandStory(page, original)

			// No Save button: each field saves on its own when you leave it
			await expect(card.getByRole('button', { name: 'Save' })).toHaveCount(0)
			const titleField = card.getByLabel('Story title')
			await titleField.fill(updated)
			const titleSaved = boardActionSaved(page, 'update')
			await titleField.blur()
			await titleSaved
			await expect(story(page, updated)).toBeVisible()
			await expect(story(page, updated).getByRole('status').filter({ hasText: 'Saved' }).first()).toBeVisible()

			const edited = story(page, updated)
			await edited.getByText('Click to add a description...').click()
			const description = edited.getByPlaceholder('Add a description... (Markdown supported)')
			await description.fill('An updated description')
			const descriptionSaved = boardActionSaved(page, 'update')
			await description.press('ControlOrMeta+Enter')
			await descriptionSaved
			await expect(edited.getByText('An updated description')).toBeVisible()

			await page.reload()
			await waitForHydration(page)
			const reloaded = await expandStory(page, updated)
			await expect(reloaded.getByText('An updated description')).toBeVisible()
		})

		test('delete removes the story', async ({ page }) => {
			const title = `Delete Test ${Date.now()}`
			await addStory(page, title)
			const card = await expandStory(page, title)
			page.once('dialog', dialog => dialog.accept())
			await card.getByRole('button', { name: 'Delete story' }).click()
			await expect(story(page, title)).toHaveCount(0)
		})
	})

	test('long words and labels stay inside their card, clear of its buttons', async ({ page }) => {
		const board = page.url()
		const key = await createApiKey(page)
		const title = `Fix ${'getUserAuthenticationToken'.repeat(3)}`
		const label = 'W'.repeat(50)
		const projectId = new URL(board).pathname.split('/').pop()
		await mcp(page, key, 'create_label', { projectId, name: label })
		await mcp(page, key, 'create_story', { projectId, title, labels: [label], description: title.repeat(2) })

		for (const width of [1280, 390]) {
			await page.setViewportSize({ width, height: 844 })
			await page.goto(board)
			await waitForHydration(page)
			if (width === 390)
				await page
					.getByRole('button', { name: /^Icebox 1/ })
					.last()
					.click()
			const card = story(page, title)
			await expect(card.getByRole('button', { name: 'To backlog' })).toBeVisible()
			const fits = () => card.evaluate(el => el.scrollWidth <= el.clientWidth)
			expect(await fits(), `closed at ${width}`).toBe(true)
			const text = await card.getByText(title, { exact: true }).evaluate(el => el.scrollWidth <= el.clientWidth)
			expect(text, `title at ${width}`).toBe(true)
			await card.focus()
			await page.keyboard.press('Enter')
			await expect(card.getByLabel('Story title')).toBeVisible()
			expect(await fits(), `open at ${width}`).toBe(true)
			await page.keyboard.press('Escape')
			await expect(card.getByLabel('Story title')).toHaveCount(0)
		}
	})

	test.describe('search', () => {
		test('finds stories by title, and clearing it shows the board again', async ({ page }) => {
			const term = `Needle${Date.now()}`
			const first = `${term} first`
			const second = `${term} second`
			const other = `Hay ${Date.now()}`
			await addStory(page, first)
			await addStory(page, second)
			await addStory(page, other)

			const search = page.getByRole('textbox', { name: 'Search stories' })
			await search.fill(term)
			const found = page.getByRole('list', { name: 'Stories found' }).getByRole('listitem')
			await expect(found).toHaveText([new RegExp(first), new RegExp(second)])
			await expect(story(page, other)).toBeHidden()

			await search.fill('')
			await expect(story(page, other)).toBeVisible()
		})

		test('expanded story shows the labels row', async ({ page }) => {
			const title = `Label Test ${Date.now()}`
			await addStory(page, title)
			const card = await expandStory(page, title)
			await expect(card.getByText('Labels', { exact: true })).toBeVisible()
		})
	})

	test.describe('expanded card', () => {
		test('a new comment shows without reopening the card', async ({ page }) => {
			const title = `Comment ${Date.now()}`
			await addStory(page, title)
			const card = await expandStory(page, title)
			await card.getByLabel('New comment').fill('Looks good to me')
			await card.getByRole('button', { name: 'Comment', exact: true }).click()
			await expect(card.getByLabel('Comments').getByText('Looks good to me')).toBeVisible()
			await expect(card.getByText('No comments yet')).toBeHidden()
		})

		test('creating and removing a label keeps the card open, and the description typed before it saves', async ({ page }) => {
			const title = `Labels ${Date.now()}`
			await addStory(page, title)
			const card = await expandStory(page, title)
			await card.getByText('Click to add a description...').click()
			const description = card.getByPlaceholder('Add a description... (Markdown supported)')
			await description.fill('Saved on the way out')

			// Leaving the description for the label picker saves it
			const descriptionSaved = boardActionSaved(page, 'update')
			await card.getByRole('button', { name: 'Add label' }).click()
			await descriptionSaved
			await card.getByRole('combobox', { name: 'Add label' }).fill('needs design')
			const created = boardActionSaved(page, 'createLabel')
			await card.getByRole('option', { name: 'Create needs design' }).click()
			await created
			await expect(card.getByRole('button', { name: 'Remove needs design label' })).toBeVisible()

			const removed = boardActionSaved(page, 'removeLabel')
			await card.getByRole('button', { name: 'Remove needs design label' }).click()
			await removed
			await expect(card.getByRole('button', { name: 'Remove needs design label' })).toBeHidden()

			await expect(card.getByLabel('Story title')).toBeVisible()
			await expect(description).toHaveValue('Saved on the way out')
			await page.reload()
			await waitForHydration(page)
			await expect((await expandStory(page, title)).getByText('Saved on the way out')).toBeVisible()
		})

		test('Esc in a field puts back the saved value and keeps the card open', async ({ page }) => {
			const title = `Esc ${Date.now()}`
			await addStory(page, title)
			const card = await expandStory(page, title)
			const field = card.getByLabel('Story title')
			await field.fill('Typed then abandoned')
			await field.press('Escape')
			await expect(field).toHaveValue(title)
			await expect(card.getByLabel('Story title')).toBeVisible()
			// A second Esc, outside any field, closes the card
			await page.keyboard.press('Escape')
			await expect(card.getByLabel('Story title')).toBeHidden()
		})

		test('changing points shows in history, and revert sets them back', async ({ page }) => {
			const title = `History ${Date.now()}`
			await addStory(page, title)
			const card = await expandStory(page, title)

			const estimated = boardActionSaved(page, 'update')
			await card.getByRole('combobox', { name: 'Points' }).click()
			await page.getByRole('option', { name: '2', exact: true }).click()
			await estimated
			const changed = boardActionSaved(page, 'update')
			await card.getByRole('combobox', { name: 'Points' }).click()
			await page.getByRole('option', { name: '4', exact: true }).click()
			await changed
			await expect(card.getByRole('combobox', { name: 'Points' })).toHaveText('4')

			await card.getByRole('button', { name: 'History' }).click()
			const history = card.getByRole('region', { name: 'History' })
			const line = history.getByRole('listitem').filter({ hasText: 'You changed points 2 → 4' })
			await expect(line).toBeVisible()
			await expect(history.getByText('You estimated this at 2 points')).toBeVisible()
			await expect(history.getByText('You created this')).toBeVisible()

			const reverted = boardActionSaved(page, 'revert')
			await line.getByRole('button', { name: /^Revert/ }).click()
			await reverted
			await expect(card.getByRole('combobox', { name: 'Points' })).toHaveText('2')
			// The revert is a change of its own, newest first
			await expect(history.getByRole('listitem').first()).toContainText('You changed points 4 → 2')
			await expect(line.getByRole('button', { name: /^Revert/ })).toHaveCount(0)
		})

		test('a stray key on a shut list changes nothing, and letters still find a choice once it is open', async ({ page }) => {
			const title = `Keys ${Date.now()}`
			await addStory(page, title)
			const card = await expandStory(page, title)
			for (const [name, keys] of [
				['State', 'adrcAC'],
				['Points', '24'],
				['Story type', 'bc'],
			] as const) {
				const list = card.getByRole('combobox', { name, exact: true })
				const before = (await list.textContent()) ?? ''
				await list.focus()
				for (const key of keys) {
					await page.keyboard.press(key)
					await expect(list).toHaveText(before)
				}
			}

			const state = card.getByRole('combobox', { name: 'State', exact: true })
			await state.focus()
			await page.keyboard.press('Enter')
			await expect(page.getByRole('option', { name: 'Icebox' })).toBeFocused()
			await page.keyboard.press('d')
			await expect(page.getByRole('option', { name: 'Delivered' })).toBeFocused()
			await page.keyboard.press('Escape')
			await expect(state).toHaveText('Icebox')
			await expect(state).toHaveAttribute('aria-expanded', 'false')
			// The focus is back on the list, and the board's own shortcuts still work from there
			await expect(state).toBeFocused()
			await page.keyboard.press('/')
			await expect(page.getByRole('textbox', { name: 'Search stories' })).toBeFocused()
		})

		test('dragging across the title selects text instead of dragging the card', async ({ page }) => {
			const title = `Selectable title ${Date.now()}`
			await addStory(page, title)
			const card = await expandStory(page, title)
			const field = card.getByLabel('Story title')
			const box = await field.boundingBox()
			if (!box) throw new Error('title field has no box')
			await page.mouse.move(box.x + 4, box.y + box.height / 2)
			await page.mouse.down()
			await page.mouse.move(box.x + 80, box.y + box.height / 2, { steps: 8 })
			await expect(page.locator('.ring-blue-400.shadow-2xl')).toHaveCount(0)
			await page.mouse.up()
			const selected = await field.evaluate(el => {
				const input = el as HTMLTextAreaElement
				return input.selectionEnd - input.selectionStart
			})
			expect(selected).toBeGreaterThan(0)
			await expect(field).toBeVisible()
		})

		test('copy link opens the same story', async ({ page }) => {
			const first = `Linked first ${Date.now()}`
			const second = `Linked second ${Date.now()}`
			await addStory(page, first)
			await addStory(page, second)
			const card = await expandStory(page, second)
			await card.getByRole('button', { name: 'Copy link to story' }).click()
			await expect.poll(() => clipboardText(page)).toMatch(/\?story=\d+$/)

			await page.goto(await clipboardText(page))
			await waitForHydration(page)
			await expect(story(page, second).getByLabel('Story title')).toBeVisible()
			await expect(story(page, first).getByLabel('Story title')).toBeHidden()
		})
	})

	test.describe('adding from the Current column', () => {
		test('lands in Current as planned', async ({ page }) => {
			const title = `Current add ${Date.now()}`
			await addStory(page, title, { to: 'Current' })
			const card = await expandStory(page, title)
			await expect(card.getByRole('combobox', { name: 'State' })).toHaveText('Planned')
		})

		test('is visible on a phone after adding', async ({ page }) => {
			await page.setViewportSize({ width: 390, height: 844 })
			const title = `Phone add ${Date.now()}`
			// An empty project opens on the Icebox tab, where its first story goes
			await page.getByRole('button', { name: 'Current / Backlog 0' }).click()
			await addStory(page, title, { to: 'Current' })
			await expect(page.getByRole('button', { name: 'Current / Backlog 1' })).toBeVisible()
		})
	})
})
