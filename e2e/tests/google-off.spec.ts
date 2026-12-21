import { test, expect } from '@playwright/test'
import { GOOGLE_ON } from '../utils/fakeGoogle'

// Run with E2E_GOOGLE=off and no GOOGLE_CLIENT_ID in .dev.vars
test.skip(GOOGLE_ON, 'needs a server without Google keys')

test('without Google keys the button is hidden and the routes are not there', async ({ page }) => {
	for (const path of ['/login', '/signup']) {
		await page.goto(path)
		await expect(page.getByPlaceholder('Email')).toBeVisible()
		await expect(page.getByText(/Google/)).toHaveCount(0)
	}
	for (const path of ['/auth/google', '/auth/google/callback', '/auth/google/connect']) {
		expect((await page.request.get(path)).status()).toBe(404)
	}
})
