import { defineConfig, devices } from '@playwright/test'
import { FAKE_GOOGLE_ORIGIN, GOOGLE_ON } from './e2e/utils/fakeGoogle'
import { SERVER_LOG } from './e2e/utils/serverLog'

// Dedicated e2e port so the suite never collides with a dev server another session is running.
const PORT = process.env.E2E_PORT ?? '5188'
const baseURL = process.env.PLAYWRIGHT_BASE_URL ?? `http://localhost:${PORT}`

export default defineConfig({
	testDir: './e2e',
	globalSetup: './e2e/global-setup.ts',
	fullyParallel: true,
	forbidOnly: !!process.env.CI,
	retries: 0,
	// Every worker shares one local D1; the wrangler dev proxy serialises writes badly under contention.
	workers: 1,
	reporter: process.env.CI ? 'html' : 'list',
	use: {
		baseURL,
		trace: 'on-first-retry',
		screenshot: 'only-on-failure',
	},
	// Longer than the longest single wait, so a slow login fails as itself
	timeout: 60_000,
	projects: [
		{
			name: 'chromium',
			// Headless Chromium refuses a copy without this; the other two allow one from a click and don't know the name
			use: { ...devices['Desktop Chrome'], permissions: ['clipboard-read', 'clipboard-write'] },
		},
		// On demand: --project=firefox, npm run test:e2e:webkit, or npm run test:e2e:all
		{
			name: 'firefox',
			use: { ...devices['Desktop Firefox'] },
		},
		{
			name: 'webkit',
			use: { ...devices['Desktop Safari'] },
		},
	],
	// Skip auto-starting a server when the caller pinned a base URL.
	webServer: process.env.PLAYWRIGHT_BASE_URL
		? undefined
		: {
				// The dev server logs reset links instead of emailing them, and tests read them from there
				command: `PORT=${PORT} npm run dev > '${SERVER_LOG}'`,
				env: GOOGLE_ON ? { VITE_FAKE_GOOGLE_ORIGIN: FAKE_GOOGLE_ORIGIN } : {},
				url: baseURL,
				reuseExistingServer: !process.env.CI,
				timeout: 120000,
			},
})
