import { expect, type Locator, type Page, type Request } from '@playwright/test'
import { z } from 'zod'
import { createApiKey, createProject, mcp, openBoard, signupFreshUser } from './fixtures'

export const card = (page: Page, title = 'Checkout'): Locator =>
	page.getByRole('button', { name: `Story: ${title}`, exact: true })
export const box = (page: Page): Locator => page.getByRole('textbox', { name: 'New comment' })
const list = (page: Page): Locator => page.getByLabel('Comments', { exact: true })
export const rows = (page: Page): Locator => list(page).locator(':scope > div')
export const Id = z.object({ id: z.string() })
export const Saved = z.object({ comments: z.array(z.object({ content: z.string(), author: z.string().nullable() })) })

export async function setup(page: Page) {
	await signupFreshUser(page)
	const projectId = await createProject(page, `Comments ${Date.now()}`)
	const key = await createApiKey(page)
	const create = async (title: string) =>
		Id.parse(await mcp(page, key, 'create_story', { projectId, title, state: 'unstarted' })).id
	const storyId = await create('Checkout')
	await create('Refunds')
	await openBoard(page, projectId)
	await card(page).click()
	await expect(page.getByText('No comments yet')).toBeVisible()
	return {
		projectId,
		storyId,
		key,
		saved: async () => Saved.parse(await mcp(page, key, 'get_story', { projectId, storyId })).comments.map(c => c.content),
		agentSays: (content: string) => mcp(page, key, 'add_comment', { projectId, storyId, content }),
	}
}

export const isPost = (r: Request) =>
	r.method() === 'POST' && (new URLSearchParams(r.postData() ?? '').get('json') ?? '').includes('"type":"addComment"')

type End = 'save' | 'refuse' | 'drop' | 'lose the answer'

/** Keeps each comment from the server, or with 'answer' only its answer from the page, until told how it ends. */
export async function holdPosts(page: Page, hold: 'save' | 'answer' = 'save') {
	const ends: Array<(end: End) => void> = []
	await page.route(/\/tracker\/[^/]+\.data/, async route => {
		if (!isPost(route.request())) return route.fallback()
		const early = hold === 'answer' ? await route.fetch() : null
		const end = await new Promise<End>(resolve => ends.push(resolve))
		// The page may have gone meanwhile
		const finish = async () => {
			if (end === 'drop') return route.abort()
			// The server turns down what it can't read
			if (end === 'refuse') {
				const json = JSON.stringify({ type: 'addComment', id: 'nonsense' })
				return route.fulfill({ response: await route.fetch({ postData: new URLSearchParams({ json }).toString() }) })
			}
			const response = early ?? (await route.fetch())
			return end === 'lose the answer' ? route.abort() : route.fulfill({ response })
		}
		await finish().catch(() => {})
	})
	return {
		/** How many are waiting or were let go */
		count: () => ends.length,
		end: async (nth: number, end: End) => {
			await expect.poll(() => ends.length).toBeGreaterThan(nth)
			ends[nth](end)
		},
	}
}

export async function post(page: Page, text: string): Promise<void> {
	await box(page).fill(text)
	await box(page).press('ControlOrMeta+Enter')
}

export const storedDrafts = (page: Page): Promise<string[]> =>
	page.evaluate(() => Object.keys(localStorage).filter(key => key.startsWith('draft:')))

export const cardCount = (page: Page, title = 'Checkout'): Locator =>
	card(page, title).locator('span:has(> svg.lucide-message-square)')
