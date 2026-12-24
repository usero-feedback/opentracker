import { expect, test, type Browser, type Page } from '@playwright/test'
import { box, card, cardCount, holdPosts, Id, isPost, post, rows, Saved, setup, storedDrafts } from '../utils/comments'
import {
	createApiKey,
	createProject,
	errorToast,
	fillAuthForm,
	generateTestEmail,
	mcp,
	signupFreshUser,
	TEST_USER_PASSWORD,
	useFreshClientIp,
	waitForHydration,
} from '../utils/fixtures'

// A comment whose saving goes wrong: never saved twice, never lost without a word, never under someone else's name

/** A board that hears of nothing until it is reloaded, so only the ids can keep a comment from being saved twice. */
async function setupDeaf(page: Page) {
	await page.routeWebSocket(/\/live$/, () => {})
	await signupFreshUser(page)
	const projectId = await createProject(page, `Deaf ${Date.now()}`)
	const key = await createApiKey(page)
	const { id: storyId } = Id.parse(await mcp(page, key, 'create_story', { projectId, title: 'Checkout', state: 'unstarted' }))
	await page.goto(`/tracker/${projectId}?story=1`)
	await waitForHydration(page)
	await expect(page.getByText('No comments yet')).toBeVisible()
	// Nor of the comments, asked for again after a lost answer
	await page.route(/\/comments\.data/, route => route.abort())
	const story = async () => await mcp(page, key, 'get_story', { projectId, storyId })
	return { saved: async () => Saved.parse(await story()).comments.map(c => c.content), story }
}

/** The server has the first one, and its answer never comes. */
async function loseFirstAnswer(page: Page) {
	await page.route(
		/\/tracker\/[^/]+\.data/,
		async route => {
			if (!isPost(route.request())) return route.fallback()
			await route.fetch()
			await route.abort('connectionreset')
		},
		{ times: 1 },
	)
}

test('a comment saved without an answer is not saved again with what was typed since', async ({ page }) => {
	const { saved } = await setupDeaf(page)
	await loseFirstAnswer(page)
	await post(page, 'One')
	await expect(box(page)).toHaveValue('One')
	await box(page).press('ControlOrMeta+End')
	await box(page).pressSequentially('\n\nTwo')
	await box(page).press('ControlOrMeta+Enter')
	await expect(box(page)).toHaveValue('')
	await expect.poll(saved).toEqual(['One', 'Two'])
	await expect.poll(() => storedDrafts(page)).toEqual([])
	await expect(rows(page)).toContainText(['One', 'Two'])
	await expect(rows(page)).toHaveCount(2)
	expect(await saved()).toEqual(['One', 'Two'])
})

for (const since of ['', 'And another thing']) {
	test(`nor when the story is closed with it${since && ' and more'}`, async ({ page }) => {
		const { saved, story } = await setupDeaf(page)
		await loseFirstAnswer(page)
		await post(page, 'Not doing this')
		await expect(box(page)).toHaveValue('Not doing this')
		if (since) await box(page).fill(`Not doing this\n\n${since}`)
		await page.getByRole('button', { name: 'Close with comment' }).click()
		await expect(card(page)).toHaveCount(0)
		expect(await story()).toMatchObject({ state: 'closed' })
		expect(await saved()).toEqual(['Not doing this', ...(since ? [since] : [])])
		expect(await storedDrafts(page)).toEqual([])
	})
}

test('a lost answer clears up by itself once the server can be asked', async ({ page }) => {
	const { saved } = await setup(page)
	await page.route(
		/\/tracker\/[^/]+\.data/,
		async route => {
			if (!isPost(route.request())) return route.fallback()
			await route.fetch()
			await page.context().setOffline(true)
			await route.abort('connectionreset')
		},
		{ times: 1 },
	)
	await post(page, 'One')
	await expect(box(page)).toHaveValue('One')
	await box(page).press('ControlOrMeta+End')
	await box(page).pressSequentially('\n\nTwo')
	await box(page).press('ControlOrMeta+Enter')
	await expect(page.getByRole('alert').filter({ hasText: 'Not saved' })).toBeVisible()
	await expect(box(page)).toHaveValue('One\n\nTwo')
	await page.context().setOffline(false)
	await expect(box(page)).toHaveValue('Two', { timeout: 40_000 })
	await box(page).press('ControlOrMeta+Enter')
	await expect.poll(saved).toEqual(['One', 'Two'])
	await expect(rows(page)).toHaveCount(2)
})

test('the second of three refused, all three sent again are saved once each and in order', async ({ page }) => {
	const { saved } = await setup(page)
	const posts = await holdPosts(page)
	for (const text of ['One', 'Two', 'Three']) await post(page, text)
	await posts.end(0, 'save')
	await posts.end(1, 'drop')
	await expect(box(page)).toHaveValue('Two\n\nThree')
	await expect(rows(page)).toHaveCount(1)
	await box(page).press('ControlOrMeta+Enter')
	await posts.end(2, 'save')
	await posts.end(3, 'save')
	await expect.poll(saved).toEqual(['One', 'Two', 'Three'])
	await expect(rows(page)).toContainText(['One', 'Two', 'Three'])
})

test('three quick ones and the tab closed: it asks first, and all three are saved', async ({ page, context, browserName }) => {
	const { projectId } = await setup(page)
	// Slow answers, and the last look at the page is from another tab
	await page.route(/\/tracker\/[^/]+\.data/, async route => {
		if (!isPost(route.request())) return route.fallback()
		const response = await route.fetch()
		await new Promise(resolve => setTimeout(resolve, 1_000))
		await route.fulfill({ response }).catch(() => {})
	})
	const next = await context.newPage()
	await page.bringToFront()
	for (const text of ['One', 'Two', 'Three']) await post(page, text)
	await expect(rows(page)).toHaveCount(3)
	// A route could not pass on what a closing page sends
	await page.unrouteAll({ behavior: 'ignoreErrors' })
	const asked = page.waitForEvent('dialog')
	const closed = page.waitForEvent('close')
	await page.close({ runBeforeUnload: true })
	const dialog = await asked
	expect(dialog.type()).toBe('beforeunload')
	await dialog.accept()
	await closed

	await next.goto(`/tracker/${projectId}?story=1`)
	await waitForHydration(next)
	await expect(rows(next)).toContainText(['One', 'Two', 'Three'])
	await expect(rows(next)).toHaveCount(3)
	await expect(box(next)).toHaveValue('')
	// WebKit closed without letting go of them, so they are another tab's for a minute
	if (browserName !== 'webkit') await expect.poll(() => storedDrafts(next)).toEqual([])
})

/** Someone else on the project, in a browser of their own. */
async function addMember(browser: Browser, page: Page, projectId: string) {
	const email = generateTestEmail()
	await page.goto(`/tracker/${projectId}/members`)
	await waitForHydration(page)
	await page.locator('#invite-email').fill(email)
	await page.locator('#invite-role').selectOption('member')
	await page.getByRole('button', { name: 'Invite', exact: true }).click()
	const link = page.getByRole('textbox', { name: `Invite link for ${email}` })
	await expect(link).toHaveValue(/\/invite\/[A-Za-z0-9_-]+$/)
	const context = await browser.newContext({ baseURL: test.info().project.use.baseURL })
	const theirs = await context.newPage()
	await useFreshClientIp(theirs)
	await theirs.goto(await link.inputValue())
	await theirs.waitForURL(/\/signup\?/)
	await waitForHydration(theirs)
	await theirs.getByPlaceholder('Password').fill(TEST_USER_PASSWORD)
	await theirs.getByRole('button', { name: 'Create Account' }).click()
	await theirs.waitForURL(/\/invite\//)
	await waitForHydration(theirs)
	await theirs.getByRole('button', { name: /^Join / }).click()
	await theirs.waitForURL(new RegExp(`/tracker/${projectId}$`))
	return { email, page: theirs, close: () => context.close() }
}

test('someone else logging in never posts what the last person wrote', async ({ page, browser }) => {
	const { projectId, storyId, key } = await setup(page)
	const other = await addMember(browser, page, projectId)
	await other.close()
	await page.goto(`/tracker/${projectId}?story=1`)
	await waitForHydration(page)
	await expect(page.getByText('No comments yet')).toBeVisible()
	const full = async () => {
		const story = await mcp(page, key, 'get_story', { projectId, storyId })
		return Saved.parse(story).comments.map(c => ({ content: c.content, author: c.author }))
	}

	// The first one's answer hangs until the other person is in
	const gate = Promise.withResolvers<void>()
	let posts = 0
	await page.route(/\/tracker\/[^/]+\.data/, async route => {
		if (!isPost(route.request()) || posts++ > 0) return route.fallback()
		const response = await route.fetch()
		await gate.promise
		await route.fulfill({ response }).catch(() => {})
	})
	await post(page, 'First')
	await post(page, 'Second, private')
	await expect(rows(page)).toHaveCount(2)
	await page.getByRole('button', { name: 'Log out' }).filter({ visible: true }).first().click()
	await expect.poll(async () => (await full()).map(c => c.content)).toEqual(['First', 'Second, private'])
	await page.waitForURL(url => !url.pathname.startsWith('/tracker/'))
	expect(await storedDrafts(page)).toEqual([])

	// Within the app, so the page and what it remembers stay
	if (!page.url().includes('/login')) await page.locator('a[href^="/login"]').filter({ visible: true }).first().click()
	await page.waitForURL(/\/login/)
	await fillAuthForm(page, other.email, TEST_USER_PASSWORD)
	await page.getByRole('button', { name: 'Log In' }).click()
	await page.waitForURL(/\/tracker/)
	gate.resolve()
	await page.waitForTimeout(1_500)
	const saved = await full()
	expect(saved.map(c => c.content)).toEqual(['First', 'Second, private'])
	expect(saved[1].author).toBe(saved[0].author)
	expect(saved[1].author).not.toBe(other.email.split('@')[0])
	await expect(errorToast(page, 'was not saved')).toHaveCount(0)
})

test('logging out when it can not be saved asks, and staying keeps it', async ({ page }) => {
	await setup(page)
	await holdPosts(page)
	await post(page, 'Hanging')
	const asked = page.waitForEvent('dialog')
	await page.getByRole('button', { name: 'Log out' }).filter({ visible: true }).first().click()
	const dialog = await asked
	expect(dialog.message()).toBe('Still saving. Leave anyway?')
	await dialog.dismiss()
	await expect(rows(page)).toContainText(['Hanging'])
	await expect(card(page)).toBeVisible()
})

test('someone made a viewer during the save still has their text to copy', async ({ page, browser }) => {
	const { projectId } = await setup(page)
	const member = await addMember(browser, page, projectId)
	const theirs = member.page
	try {
		await theirs.goto(`/tracker/${projectId}?story=1`)
		await waitForHydration(theirs)
		await expect(theirs.getByText('No comments yet')).toBeVisible()
		const posts = await holdPosts(theirs)
		await post(theirs, 'Long careful text')
		await page.reload()
		await waitForHydration(page)
		const changed = page.waitForResponse(r => r.request().method() === 'POST' && r.url().includes('/members'))
		await page.getByRole('combobox', { name: `Role for ${member.email.split('@')[0]}` }).selectOption('viewer')
		await changed
		await posts.end(0, 'save')
		await expect(theirs.getByRole('button', { name: 'Comment', exact: true })).toHaveCount(0)
		await expect(box(theirs)).toHaveValue('Long careful text')
		await expect(rows(theirs)).toHaveCount(0)
		await theirs.reload()
		await waitForHydration(theirs)
		await expect(box(theirs)).toHaveValue('Long careful text')
		// Gone once they have cut it out
		await box(theirs).fill('')
		await expect(box(theirs)).toHaveCount(0)
	} finally {
		await member.close()
	}
})

test('the text of a comment whose story was deleted during the save can be copied', async ({ page, baseURL }) => {
	const { projectId, storyId } = await setup(page)
	const posts = await holdPosts(page)
	await post(page, 'Long careful text')
	const json = JSON.stringify({ type: 'delete', storyId })
	const deleted = await page.request.post(`/tracker/${projectId}.data`, { form: { json }, headers: { Origin: baseURL ?? '' } })
	expect(deleted.ok()).toBe(true)
	await posts.end(0, 'save')
	const lost = page.getByRole('status').filter({ hasText: 'Your comment on TR-1 was not saved, as the story is gone.' })
	await expect(lost).toContainText('Long careful text')
	await expect(card(page)).toHaveCount(0)
	await lost.getByRole('button', { name: 'Copy comment' }).click()
	await lost.getByRole('button', { name: 'Dismiss' }).click()
	await expect(lost).toHaveCount(0)
	expect(await storedDrafts(page)).toEqual([])
})

test('two tabs on one story each save their own', async ({ page, context }) => {
	const { saved, projectId } = await setup(page)
	const second = await context.newPage()
	await second.goto(`/tracker/${projectId}?story=1`)
	await waitForHydration(second)
	await expect(second.getByText('No comments yet')).toBeVisible()
	const posts = await holdPosts(page)
	await post(page, 'From one')
	await post(second, 'From two')
	await expect.poll(saved).toEqual(['From two'])
	await second.reload()
	await waitForHydration(second)
	await expect(rows(second)).toHaveCount(1)
	await expect(box(second)).toHaveValue('')
	await posts.end(0, 'save')
	await expect(rows(second)).toHaveCount(2, { timeout: 15_000 })
	await expect(rows(page)).toHaveCount(2)
	expect(await box(page).inputValue()).toBe('')
	expect(await box(second).inputValue()).toBe('')
	expect(await saved()).toEqual(['From two', 'From one'])
})

test('is never drawn twice while saves, reloads and live updates cross', async ({ page }) => {
	const { saved, agentSays } = await setup(page)
	await page.evaluate(() => {
		const doubles: string[] = []
		Object.assign(window, { doubles })
		new MutationObserver(() => {
			const texts = [...document.querySelectorAll('[aria-label="Comments"] > div')].map(
				row => row.lastElementChild?.lastElementChild?.textContent,
			)
			if (new Set(texts).size !== texts.length) doubles.push(texts.join('|'))
		}).observe(document.body, { subtree: true, childList: true, characterData: true })
	})
	// Uneven, and the same on every run
	let nth = 0
	const wait = () => new Promise(resolve => setTimeout(resolve, (nth++ * 137) % 450))
	await page.route(/\/tracker\/.*\.data/, async route => {
		await wait()
		const response = await route.fetch()
		await wait()
		await route.fulfill({ response }).catch(() => {})
	})
	const mine = Array.from({ length: 6 }, (_, i) => `mine ${i}`)
	for (const [i, text] of mine.entries()) {
		await post(page, text)
		if (i % 2) await agentSays(`agent ${i}`)
	}
	await expect.poll(async () => (await saved()).filter(c => c.startsWith('mine')), { timeout: 30_000 }).toEqual(mine)
	await expect(rows(page)).toHaveCount(9, { timeout: 15_000 })
	await expect(cardCount(page)).toHaveText('9', { timeout: 15_000 })
	expect(await page.evaluate(() => Reflect.get(window, 'doubles'))).toEqual([])
})
