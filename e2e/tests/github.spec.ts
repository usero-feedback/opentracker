import { createHmac, randomUUID } from 'node:crypto'
import { expect, test, type Page } from '@playwright/test'
import { pullPayload, pushPayload } from '../../app/test/github-payloads'
import { clipboardText, createProject, openBoard, signupFreshUser, waitForHydration } from '../utils/fixtures'

async function deliver(page: Page, url: string, secret: string, event: string, payload: object): Promise<number> {
	const data = JSON.stringify(payload)
	const response = await page.request.post(url, {
		headers: {
			'Content-Type': 'application/json',
			'User-Agent': 'GitHub-Hookshot/044aadd',
			'X-GitHub-Event': event,
			'X-GitHub-Delivery': randomUUID(),
			'X-Hub-Signature-256': `sha256=${createHmac('sha256', secret).update(data).digest('hex')}`,
		},
		data,
	})
	return response.status()
}

test.describe('GitHub commits', () => {
	test('an owner turns it on, and a signed push moves the card on an open board', async ({ page }) => {
		test.setTimeout(90_000)
		await signupFreshUser(page)
		const projectId = await createProject(page, 'Pushed')
		const settings = async () => {
			await page.goto(`/tracker/${projectId}/settings`)
			await waitForHydration(page)
		}
		await settings()
		const section = page.getByRole('region', { name: 'GitHub commits' })
		await section.getByRole('button', { name: 'Turn on' }).click()
		const secretField = section.getByRole('textbox', { name: 'Secret' })
		const secret = await secretField.inputValue()
		await section.getByRole('button', { name: 'Copy secret' }).click()
		expect(await clipboardText(page)).toBe(secret)
		const url = await section.getByRole('textbox', { name: 'Payload URL' }).inputValue()
		expect(url).toBe(new URL(`/api/github/${projectId}`, page.url()).href)
		await expect(section).toContainText('Nothing received yet')

		await openBoard(page, projectId)
		await page.locator('[aria-label="Add story to Current"]:visible').first().click()
		const dialog = page.getByRole('dialog', { name: 'Add Story' })
		await dialog.locator('#title').fill('Round tax')
		await dialog.getByRole('button', { name: 'Add to Current' }).click()
		const story = page.getByRole('button', { name: 'Story: Round tax' })
		await expect(story).toBeVisible()

		expect(await deliver(page, url, 'not the secret', 'push', pushPayload(['[Finishes #1] Forged']))).toBe(401)
		expect(await deliver(page, url, secret, 'push', pushPayload(['[Finishes #1] Round tax to cents']))).toBe(202)
		// The board is still open and hears about it by itself
		await expect(story.getByRole('button', { name: 'Deliver story' })).toBeVisible()

		const pull = pullPayload('closed', { title: '[Delivers #1] Round tax to cents', merged: true })
		expect(await deliver(page, url, secret, 'pull_request', pull)).toBe(202)
		await expect(story.getByRole('button', { name: 'Accept story' })).toBeVisible()
		await expect(story.getByRole('link', { name: 'Open github.com/acme/web/pull/7' })).toBeVisible()

		await page.goto(`/tracker/${projectId}?story=1`)
		await waitForHydration(page)
		// The feedback widget has a Comments box too
		const comments = story.getByLabel('Comments', { exact: true })
		await expect(comments).toContainText('octocat (GitHub)')
		await expect(comments).toContainText('[Finishes #1] Round tax to cents, Ana Lopez')
		await expect(comments).not.toContainText('Forged')
		await expect(comments.getByRole('link', { name: 'Pull request #7' })).toHaveAttribute(
			'href',
			'https://github.com/acme/web/pull/7',
		)

		await settings()
		await expect(section).toContainText('Pull request worked, just now')
		await expect(secretField).toHaveCount(0)
		expect(await page.content()).not.toContain(secret)

		// Asked first, and Esc keeps the secret that works
		await section.getByRole('button', { name: 'New secret' }).click()
		await expect(section.getByRole('group', { name: 'Make a new secret?' })).toContainText('Commits stop moving stories until')
		await page.keyboard.press('Escape')
		expect(await deliver(page, url, secret, 'ping', { zen: 'Keep it logically awesome.', hook_id: 1 })).toBe(202)
		await section.getByRole('button', { name: 'New secret' }).click()
		await section.getByRole('group').getByRole('button', { name: 'New secret' }).click()
		await expect(secretField).not.toHaveValue(secret)
		expect(await deliver(page, url, secret, 'ping', { zen: 'Keep it logically awesome.', hook_id: 1 })).toBe(401)

		await section.getByRole('button', { name: 'Turn off' }).click()
		await section.getByRole('group').getByRole('button', { name: 'Turn off' }).click()
		await expect(section.getByRole('button', { name: 'Turn on' })).toBeVisible()
	})

	test('its buttons act at once: they are no unsaved change, and leave the ones typed above alone', async ({ page }) => {
		await signupFreshUser(page)
		const projectId = await createProject(page, 'Acme')
		const openSettings = async () => {
			await page.goto(`/tracker/${projectId}/settings`)
			await waitForHydration(page)
		}
		const asked: string[] = []
		page.on('dialog', dialog => {
			asked.push(dialog.message())
			void dialog.accept()
		})
		const section = page.getByRole('region', { name: 'GitHub commits' })
		const secret = section.getByRole('textbox', { name: 'Secret' })
		const name = page.getByLabel('Name', { exact: true })
		const save = page.getByRole('button', { name: 'Save changes' })
		const press = async (button: 'New secret' | 'Turn off') => {
			await section.getByRole('button', { name: button }).click()
			await section.getByRole('group').getByRole('button', { name: button }).click()
		}
		const useAllThree = async (check: () => Promise<void>) => {
			await section.getByRole('button', { name: 'Turn on' }).click()
			const first = await secret.inputValue()
			await check()
			await press('New secret')
			await expect(secret).not.toHaveValue(first)
			await check()
			await press('Turn off')
			await expect(section.getByRole('button', { name: 'Turn on' })).toBeVisible()
			await check()
		}

		await openSettings()
		await useAllThree(() => expect(save).toBeDisabled())
		await page.getByRole('link', { name: 'Acme' }).click()
		await page.waitForURL(new RegExp(`/tracker/${projectId}$`))
		expect(asked).toEqual([])

		await openSettings()
		await name.fill('Acme web')
		await page.getByRole('radio', { name: '2w' }).check({ force: true })
		const stillTyped = async () => {
			await expect(name).toHaveValue('Acme web')
			await expect(page.getByRole('radio', { name: '2w' })).toBeChecked()
			await expect(save).toBeEnabled()
		}
		await useAllThree(stillTyped)
		await page.context().setOffline(true)
		await section.getByRole('button', { name: 'Turn on' }).click()
		await expect(section.getByRole('alert')).toHaveText('Not saved. Try again.')
		await page.context().setOffline(false)
		await stillTyped()

		await save.click()
		await expect(page.getByText('Saved', { exact: true })).toBeVisible()
		await openSettings()
		await expect(name).toHaveValue('Acme web')
		expect(asked).toEqual([])
	})
})
