import { test, expect, type Browser, type Page } from '@playwright/test'
import { z } from 'zod'
import { createApiKey, createProject, mcp, signupFreshUser, waitForHydration } from '../utils/fixtures'

const card = (page: Page, title: string) => page.getByRole('button', { name: `Story: ${title}` })
const history = (page: Page) => page.getByRole('region', { name: 'History' })

async function saveName(page: Page, name: string) {
	await page.goto('/profile')
	await waitForHydration(page)
	await page.getByLabel('Your name').fill(name)
	await page.getByLabel('Your name').press('Enter')
}

async function openStory(page: Page, projectId: string, title: string) {
	await page.goto(`/tracker/${projectId}`)
	await waitForHydration(page)
	await card(page, title).click()
	await history(page).getByRole('button', { name: 'History', exact: true }).click()
	await expect(history(page).getByRole('listitem').first()).toBeVisible()
}

async function asVisitor(browser: Browser, look: (page: Page) => Promise<void>) {
	const context = await browser.newContext({ baseURL: test.info().project.use.baseURL })
	try {
		await look(await context.newPage())
	} finally {
		await context.close()
	}
}

test('a name set on the profile shows on the board and in history and comments, never to a visitor', async ({
	page,
	browser,
}) => {
	const { email } = await signupFreshUser(page)
	const emailName = email.split('@')[0]
	const projectId = await createProject(page, 'Named board')
	const key = await createApiKey(page)
	const story = z.object({ id: z.string() })
	const { id } = story.parse(await mcp(page, key, 'create_story', { projectId, title: 'Saved cards', state: 'started' }))
	await mcp(page, key, 'add_comment', { projectId, storyId: id, content: 'Half done' })
	const [agent] = z
		.array(z.string())
		.parse([z.object({ startedBy: z.string() }).parse(await mcp(page, key, 'get_story', { projectId, storyId: id })).startedBy])

	// Without a name: as before, but history says whose agent it was
	await openStory(page, projectId, 'Saved cards')
	await expect(history(page).getByRole('listitem').last()).toContainText(`${emailName} · ${agent} created this`)
	await expect(page.getByLabel('Comments')).toContainText(`${emailName} · ${agent}`)

	await saveName(page, '  Zoe   Quinn ')
	await expect(page.getByText('Saved', { exact: true })).toBeVisible()
	await expect(page.getByLabel('Your name')).toHaveValue('Zoe Quinn')

	await page.goto(`/tracker/${projectId}`)
	await waitForHydration(page)
	await expect(card(page, 'Saved cards').getByTestId('started-by')).toContainText(`Zoe Quinn · ${agent}`)
	await expect(card(page, 'Saved cards').getByRole('img', { name: `Owned by Zoe Quinn (${email})` })).toHaveText('ZQ')
	await openStory(page, projectId, 'Saved cards')
	const created = history(page).getByRole('listitem').last()
	await expect(created).toContainText(`Zoe Quinn · ${agent} created this`)
	await expect(created.getByTitle(`Zoe Quinn (${email})`)).toBeVisible()
	await expect(page.getByLabel('Comments')).toContainText(`Zoe Quinn · ${agent}`)
	await expect(page.getByRole('button', { name: `Requester: Zoe Quinn (${email}). Change requester` })).toBeVisible()

	await mcp(page, key, 'update_project', { projectId, isPublic: true })
	await asVisitor(browser, async visitor => {
		const answers: string[] = []
		visitor.on('response', async response => {
			if (response.url().includes('/tracker/')) answers.push(await response.text().catch(() => ''))
		})
		await openStory(visitor, projectId, 'Saved cards')
		await expect(history(visitor).getByRole('listitem').last()).toContainText('Agent created this')
		await expect(visitor.getByText('Half done')).toBeVisible()
		const seen = [await visitor.content(), ...answers].join('\n')
		expect(answers.length).toBeGreaterThan(1)
		for (const secret of ['Zoe', 'Quinn', 'ZQ<', emailName, agent]) expect(seen, secret).not.toContain(secret)
	})
})

test('a name that can’t be used says why, and an empty one goes back to the email', async ({ page }) => {
	await signupFreshUser(page)
	const note = page.locator('#name-note')
	await saveName(page, '<b>Zoe</b>')
	await expect(note).toHaveText("Use letters, numbers, spaces and . , ' - only.")
	await page.getByLabel('Your name').fill('Zoe')
	await expect(note).toHaveText('Shown to your team. Invites add your email.')
	// One line, on the narrowest phone too
	await page.setViewportSize({ width: 375, height: 800 })
	expect((await note.boundingBox())?.height).toBeLessThan(24)
	await page.getByRole('button', { name: 'Save name' }).click()
	await expect(note).toHaveText('Saved')
	await page.reload()
	await waitForHydration(page)
	await expect(page.getByLabel('Your name')).toHaveValue('Zoe')
	await saveName(page, '')
	await expect(note).toHaveText('Saved')
	await page.reload()
	await expect(page.getByLabel('Your name')).toHaveValue('')
})

test('the name saves before the page’s scripts have loaded', async ({ page, browser }) => {
	await signupFreshUser(page)
	const context = await browser.newContext({
		baseURL: test.info().project.use.baseURL,
		javaScriptEnabled: false,
		storageState: await page.context().storageState(),
	})
	try {
		const plain = await context.newPage()
		await plain.goto('/profile')
		await plain.getByLabel('Your name').fill('Zoe Quinn')
		await plain.getByRole('button', { name: 'Save name' }).click()
		await expect(plain.locator('#name-note')).toHaveText('Saved')
		await expect(plain.getByLabel('Your name')).toHaveValue('Zoe Quinn')
	} finally {
		await context.close()
	}
})
