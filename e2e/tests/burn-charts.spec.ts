import { test, expect, type Locator, type Page } from '@playwright/test'
import { boardActionSaved as saved, createProject, signupFreshUser, waitForHydration } from '../utils/fixtures'

const story = (page: Page, title: string): Locator => page.getByRole('button', { name: `Story: ${title}` })

async function openVelocity(page: Page): Promise<Locator> {
	await page.getByRole('button', { name: 'Velocity', exact: true }).filter({ visible: true }).first().click()
	const dialog = page.getByRole('dialog', { name: 'Velocity Report' })
	await expect(dialog).toBeVisible()
	return dialog
}

test.describe('Burn charts', () => {
	test('the velocity view shows a burndown and a burnup, empty until work is estimated and accepted', async ({ page }) => {
		await signupFreshUser(page)
		await createProject(page, 'Burn charts')
		await waitForHydration(page)

		let dialog = await openVelocity(page)
		await expect(dialog.getByTestId('burndown-chart')).toContainText('No estimated stories this iteration')
		await expect(dialog.getByTestId('burnup-chart')).toContainText('Nothing accepted yet')
		await page.keyboard.press('Escape')
		await expect(dialog).toBeHidden()

		await page.locator('[aria-label="Add story to Current"]:visible').first().click()
		const add = page.getByRole('dialog', { name: 'Add Story' })
		await add.locator('#title').fill('Two pointer')
		await add.getByRole('combobox').filter({ hasText: 'Unestimated' }).click()
		await page.getByRole('option', { name: '2', exact: true }).click()
		const created = saved(page, 'create')
		await add.getByRole('button', { name: 'Add to Current' }).click()
		await created
		await expect(story(page, 'Two pointer')).toBeVisible()

		for (const action of ['Start', 'Finish', 'Deliver', 'Accept']) {
			const button = story(page, 'Two pointer').getByRole('button', { name: `${action} story` })
			const done = saved(page, 'transition')
			await button.click()
			await done
		}

		dialog = await openVelocity(page)
		const burndown = dialog.getByTestId('burndown-chart')
		const burnup = dialog.getByTestId('burnup-chart')
		await expect(burndown).toContainText('of 2 points left')
		await expect(burndown.getByRole('group', { name: /burndown/ })).toBeVisible()
		await expect(burnup).toContainText('of 2 points done')
		await expect(burnup.getByRole('group', { name: /Burnup/ })).toBeVisible()
		await expect(burnup.locator('svg path').first()).toBeVisible()
	})
})
