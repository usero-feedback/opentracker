import { createHmac } from 'node:crypto'
import { createServer } from 'node:http'
import { test, expect, type Page } from '@playwright/test'
import { boardActionSaved, clipboardText, createProject, signupFreshUser, waitForHydration } from '../utils/fixtures'

interface Delivery {
	body: string
	signature: string | undefined
}

/** A receiver on this machine that keeps every POST and answers with `status`. */
async function startReceiver() {
	const deliveries: Delivery[] = []
	const receiver = { url: '', status: 200, deliveries, close: () => new Promise<void>(done => server.close(() => done())) }
	const server = createServer((request, response) => {
		const chunks: Buffer[] = []
		request.on('data', (chunk: Buffer) => chunks.push(chunk))
		request.on('end', () => {
			const signature = request.headers['x-opentracker-signature']
			deliveries.push({ body: Buffer.concat(chunks).toString(), signature: Array.isArray(signature) ? signature[0] : signature })
			response.writeHead(receiver.status, { connection: 'close' }).end()
		})
	})
	await new Promise<void>(ready => server.listen(0, '127.0.0.1', ready))
	const address = server.address()
	if (address === null || typeof address === 'string') throw new Error('receiver has no port')
	receiver.url = `http://127.0.0.1:${address.port}/hook`
	return receiver
}

async function openSettings(page: Page, projectId: string) {
	await page.goto(`/tracker/${projectId}/settings`)
	await waitForHydration(page)
}

// A slow server gets time to answer; the page must then show it within the usual 5 seconds
const answered = (page: Page, type: string) =>
	page.waitForResponse(r => new URLSearchParams(r.request().postData() ?? '').get('json')?.includes(`"type":"${type}"`) ?? false)

test.describe('Webhooks', () => {
	test('an owner adds a webhook, a state change reaches it signed, and the page shows how it went', async ({ page }) => {
		test.setTimeout(180_000)
		const receiver = await startReceiver()
		try {
			await signupFreshUser(page)
			const projectId = await createProject(page, 'Hooked')
			await openSettings(page, projectId)

			const url = page.getByLabel('Webhook URL')
			await url.fill('https://192.168.0.1/hook')
			const refused = answered(page, 'addWebhook')
			await page.keyboard.press('Enter')
			await refused
			await expect(page.getByRole('alert')).toHaveText('The URL must be on the public internet.')

			await url.fill(receiver.url)
			const added = boardActionSaved(page, 'addWebhook')
			await page.keyboard.press('Enter')
			await added
			const row = page.getByRole('listitem', { name: receiver.url })
			await expect(row).toContainText('Nothing sent yet')
			await expect(url).toHaveValue('')
			const secret = await page.getByLabel('Signing secret, shown once').inputValue()
			expect(secret).toMatch(/^whsec_/)
			await page.getByRole('button', { name: 'Copy secret' }).click()
			await expect(page.getByRole('button', { name: 'Copied' })).toBeVisible()
			expect(await clipboardText(page)).toBe(secret)

			// Once means once
			await page.reload()
			await waitForHydration(page)
			await expect(row).toBeVisible()
			await expect(page.getByLabel('Signing secret, shown once')).toHaveCount(0)
			expect(await page.content()).not.toContain(secret)

			await page.goto(`/tracker/${projectId}`)
			await waitForHydration(page)
			await page.locator('[aria-label="Add story to Current"]:visible').first().click()
			const dialog = page.getByRole('dialog', { name: 'Add Story' })
			await dialog.locator('#title').fill('Ship it')
			const created = boardActionSaved(page, 'create')
			await dialog.getByRole('button', { name: 'Add to Current' }).click()
			await created
			await expect.poll(() => receiver.deliveries.length).toBe(1)
			const story = page.getByRole('button', { name: 'Story: Ship it' })
			await story.getByRole('button', { name: 'Estimate 2 points' }).click()
			await expect.poll(() => receiver.deliveries.length).toBe(2)
			const started = boardActionSaved(page, 'transition')
			await story.getByRole('button', { name: 'Start story' }).click()
			await started

			await expect.poll(() => receiver.deliveries.length).toBe(3)
			const [create, estimate, start] = receiver.deliveries
			expect(JSON.parse(create?.body ?? '')).toMatchObject({ event: 'story.created', story: { title: 'Ship it' } })
			expect(JSON.parse(estimate?.body ?? '')).toMatchObject({
				event: 'story.updated',
				changes: [{ field: 'points', from: null, to: 2 }],
			})
			expect(JSON.parse(start?.body ?? '')).toMatchObject({
				event: 'story.state_changed',
				project: { id: projectId, name: 'Hooked' },
				actor: { type: 'person' },
				story: { number: 1, state: 'started', url: new URL(`/tracker/${projectId}?story=1`, page.url()).href },
			})
			const mac = createHmac('sha256', secret)
				.update(start?.body ?? '')
				.digest('hex')
			expect(start?.signature).toBe(`sha256=${mac}`)

			// The result is saved just after the receiver answers
			const showsStatus = (text: string) =>
				expect(async () => {
					await openSettings(page, projectId)
					await expect(row).toContainText(text, { timeout: 1_000 })
				}).toPass()
			await showsStatus('200, just now')

			// A failing receiver shows its status, and the board still saves
			receiver.status = 500
			await page.goto(`/tracker/${projectId}`)
			await waitForHydration(page)
			const finished = boardActionSaved(page, 'transition')
			await story.getByRole('button', { name: 'Finish story' }).click()
			await finished
			await expect.poll(() => receiver.deliveries.length, { timeout: 20_000 }).toBe(6)
			await showsStatus('500, just now')

			const log = row.getByRole('table', { name: 'Recent deliveries, newest first' }).locator('tbody tr')
			// The log is saved just after the status
			await expect(async () => {
				await openSettings(page, projectId)
				await row.getByRole('button', { name: /^Recent deliveries: 500/ }).click({ timeout: 1_000 })
				await expect(log).toHaveCount(4, { timeout: 1_000 })
			}).toPass({ timeout: 20_000 })
			await expect(log.first()).toContainText('story.state_changed500')
			await expect(log.last()).toContainText('story.created200')

			await row.getByRole('button', { name: 'Delete' }).click()
			const deleted = boardActionSaved(page, 'deleteWebhook')
			await row.getByRole('button', { name: 'Delete webhook' }).click()
			await deleted
			await expect(row).toHaveCount(0)
		} finally {
			await receiver.close()
		}
	})
})
