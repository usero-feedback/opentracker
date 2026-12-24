import { test, expect, type Page } from '@playwright/test'
import { boardActionSaved, createProject, signupFreshUser, waitForHydration } from '../utils/fixtures'

const card = (page: Page, title: string) => page.getByRole('button', { name: `Story: ${title}` })

async function addToCurrent(page: Page, title: string) {
	await page.locator('[aria-label="Add story to Current"]:visible').first().click()
	const dialog = page.getByRole('dialog', { name: 'Add Story' })
	await dialog.locator('#title').fill(title)
	const created = boardActionSaved(page, 'create')
	await dialog.getByRole('button', { name: 'Add to Current' }).click()
	await created
	const estimated = boardActionSaved(page, 'update')
	await card(page, title).getByRole('button', { name: 'Estimate 2 points' }).click()
	await estimated
}

async function move(page: Page, title: string, ...buttons: string[]) {
	for (const name of buttons) {
		const moved = boardActionSaved(page, 'transition')
		await card(page, title).getByRole('button', { name }).click()
		await moved
	}
}

test('the projects page shows what matters in each project and my work across them', async ({ page }) => {
	test.setTimeout(120_000)
	await signupFreshUser(page)

	const shopId = await createProject(page, 'Shop')
	await waitForHydration(page)
	// Nothing owned yet, so no My work
	await page.goto('/tracker?list')
	await expect(page.getByRole('link', { name: /^Shop/ })).toContainText('0 stories')
	await expect(page.getByRole('heading', { name: 'My work' })).toHaveCount(0)
	await expect(page.getByText(/to review|blocked|This iteration/)).toHaveCount(0)

	await page.goto(`/tracker/${shopId}`)
	await waitForHydration(page)
	await addToCurrent(page, 'Pay by card')
	await move(page, 'Pay by card', 'Start story', 'Finish story', 'Deliver story', 'Accept story')
	await addToCurrent(page, 'Refund an order')
	await move(page, 'Refund an order', 'Start story', 'Finish story', 'Deliver story')
	await addToCurrent(page, 'Someone can pick this up')

	const siteId = await createProject(page, 'Website')
	await waitForHydration(page)
	await addToCurrent(page, 'New pricing page')
	await move(page, 'New pricing page', 'Start story')

	await page.goto('/tracker')
	await waitForHydration(page)
	const shop = page.locator(`a[href="/tracker/${shopId}"]`)
	await expect(shop).toContainText('3 stories')
	await expect(shop).toContainText('1 to review')
	await expect(shop).toContainText('This iteration: 2 of 6 points')
	await expect(shop).not.toContainText('blocked')
	const site = page.locator(`a[href="/tracker/${siteId}"]`)
	await expect(site).toContainText('This iteration: 0 of 2 points')
	await expect(site).not.toContainText('to review')

	const work = page.getByRole('region', { name: 'My work' })
	const shopWork = work.getByRole('region', { name: 'Shop' })
	await expect(shopWork.getByTestId('my-work-delivered')).toContainText('Refund an order')
	await expect(work.getByRole('region', { name: 'Website' }).getByTestId('my-work-started')).toContainText('New pricing page')
	await expect(work.getByRole('link')).toHaveCount(2)

	// Search narrows both
	await page.getByPlaceholder('Search projects...').fill('shop')
	await expect(work.getByRole('link')).toHaveCount(1)

	// The initials sit above the row's link so their names show on hover, and a click there still opens the story
	const initials = shopWork.getByTestId('owners')
	await initials.hover()
	await initials.click()
	await expect(page).toHaveURL(`/tracker/${shopId}?story=2`)
	await page.goBack()

	// The whole row opens the story on its own board
	await shopWork.getByRole('link', { name: 'Refund an order' }).click()
	await expect(page).toHaveURL(`/tracker/${shopId}?story=2`)
	await expect(page.getByRole('button', { name: 'Collapse story' })).toBeVisible()
})
