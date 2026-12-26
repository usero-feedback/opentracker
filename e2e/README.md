# E2E Testing with Playwright

This directory contains end-to-end tests for opentracker using Playwright.

## Setup

`npm run test:e2e` runs Chromium only. Firefox and WebKit (Safari's engine) run on demand, after
`npx playwright install firefox webkit`.

## Running Tests

```bash
# Run all E2E tests in Chromium
npm run test:e2e

# One other browser, or all three
npx playwright test --project=firefox
npm run test:e2e:webkit
npm run test:e2e:all

# Run tests in headed mode (with browser UI)
npm run test:e2e -- --headed

# Run tests in debug mode
npm run test:e2e -- --debug

# Run specific test file
npm run test:e2e -- tests/example.spec.ts

# Run tests with UI mode (interactive)
npx playwright test --ui
```

## Google sign-in

`google.spec.ts` runs against a fake Google (`utils/fakeGoogle.ts`) on the port above the dev server's. A dev server that is
already running on the e2e port is reused and won't know about it, so stop that one first. The hidden button needs a server
without Google:

```bash
E2E_GOOGLE=off npm run test:e2e -- google-off
```

## Password reset

`password-reset.spec.ts` reads the links the dev server logs, from `e2e/.server-<port>.log`. As with Google, a server that was
already running on the e2e port won't do.

## Project Structure

```
e2e/
├── tests/         # Test files go here (*.spec.ts)
├── utils/         # Test utilities and fixtures
│   └── fixtures.ts  # Test user credentials
└── README.md      # This file
```

## Configuration

- **Base URL**: http://localhost:5173
- **Test timeout**: 30 seconds
- **Browsers**: Chromium by default, Firefox and WebKit on demand
- **Screenshots**: Captured on failure
- **Retries**: 0 (no automatic retries)

## Test Fixtures

Test user credentials are available in `utils/fixtures.ts`:

- `TEST_USER_EMAIL`: Generates a unique email for each test run
- `TEST_USER_PASSWORD`: Test user password

## Development Notes

- Make sure the dev server is running at http://localhost:5173 before running tests
- The webServer config is commented out in playwright.config.ts - uncomment if you want Playwright to start the dev server
  automatically
- Playwright's WebKit hangs on the 64th browser context of one launch, so `test:e2e:webkit` runs the suite in three shards. If
  WebKit tests start timing out on a blank page, add a shard
- WebKit's offline mode blocks requests but not WebSockets, and it drops `Secure` cookies on `http://localhost`
- WebKit 26 misses a class change when the class's rule holds a nested one. The dev server's CSS is nested and the built CSS
  isn't, so a test that needs it runs against the build only: serve that and set `PLAYWRIGHT_BASE_URL`
- Read the clipboard with `clipboardText()`: only Chromium knows the clipboard permissions
- Screenshots and test reports will be generated in `playwright-report/` and `test-results/` directories
