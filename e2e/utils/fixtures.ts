import { expect, type BrowserContext, type Locator, type Page, type Request } from '@playwright/test'
import { z } from 'zod'
import { PATCH_FLAG } from '../../app/live/patching'

// Shared account, created by global-setup. It accumulates projects across runs, so use
// signupFreshUser() for anything that needs a clean slate.
export const TEST_USER_EMAIL = 'e2e-test@test.leantracker.app'
export const TEST_USER_PASSWORD = 'TestPassword123!'

export function generateTestEmail(): string {
	return `e2e-${Date.now()}-${Math.random().toString(36).slice(2, 8)}@test.leantracker.app`
}

// Root App stamps data-hydrated on <html> once React has attached handlers (app/root.tsx)
export async function waitForHydration(page: Page, timeout = 30_000): Promise<void> {
	await expect(page.locator('html')).toHaveAttribute('data-hydrated', 'true', { timeout })
}

// An open card loading its comments
export const isCommentsLoad = (r: Request): boolean => r.method() === 'GET' && r.url().includes('/comments.data')

// The router loading the page's own data, not an open card's comments
const isPageLoad = (r: Request): boolean => r.method() === 'GET' && r.url().includes('.data') && !isCommentsLoad(r)

// The same, leaving out a reload of just the session
export const isBoardLoad = (r: Request): boolean => isPageLoad(r) && new URL(r.url()).searchParams.get('_routes') !== 'root'

// Boards opened from here on fetch only what others changed. Works on a dev server alone: app/live/patching.ts
export const patchBoards = (context: BrowserContext): Promise<void> =>
	context.addInitScript(flag => void Reflect.set(window, flag, true), PATCH_FLAG)

// Where to click a card to open it: the middle of an unestimated icebox card is its buttons
export const ON_TITLE = { position: { x: 70, y: 16 } }

// Resolves once a board action of this type, with this in its JSON, has been saved and the loader has revalidated
export function boardActionSaved(page: Page, type: string, having = ''): Promise<void> {
	const isAction = (method: string, body: string | null) => {
		const json = method === 'POST' ? (new URLSearchParams(body ?? '').get('json') ?? '') : ''
		return json.includes(`"type":"${type}"`) && json.includes(having)
	}
	return (async () => {
		await page.waitForResponse(r => isAction(r.request().method(), r.request().postData()))
		await page.waitForResponse(r => isPageLoad(r.request()))
	})()
}

// The toast a failed board action shows
export function errorToast(page: Page, message: string): Locator {
	return page.locator('li[data-state="open"]').filter({ hasText: 'Error' }).filter({ hasText: message })
}

// Pastes instead of readText(), which Firefox and Safari put behind a prompt no test can answer
export async function clipboardText(page: Page): Promise<string> {
	const paste = await page.context().newPage()
	try {
		await paste.setContent('<textarea></textarea>')
		const field = paste.locator('textarea')
		await field.press('ControlOrMeta+v')
		return await field.inputValue()
	} finally {
		await paste.close()
	}
}

// Reloads like the browser's own button; page.reload() adds a history entry in Firefox, so Back would lead to the same page
export async function reloadInPlace(page: Page): Promise<void> {
	const loaded = page.waitForEvent('load')
	await page.evaluate(() => void setTimeout(() => location.reload()))
	await loaded
	await waitForHydration(page)
}

// Shows the results page for a search, by its address as a shared link would
export async function searchFor(page: Page, text: string): Promise<void> {
	const url = new URL(page.url())
	url.search = new URLSearchParams({ q: text }).toString()
	await page.goto(url.toString())
	await waitForHydration(page)
}

// Opens the board and waits for its live socket; the handshake finishes just after the socket is created
export async function openBoard(page: Page, projectId: string, search = ''): Promise<void> {
	const socket = page.waitForEvent('websocket', ws => ws.url().endsWith(`/tracker/${projectId}/live`))
	await page.goto(`/tracker/${projectId}${search}`)
	await waitForHydration(page)
	await socket
	await page.waitForTimeout(500)
}

export async function createApiKey(page: Page): Promise<string> {
	await page.goto('/profile')
	await waitForHydration(page)
	await page.getByRole('button', { name: 'Create a key and copy the command' }).click()
	const command = page.getByLabel('Command to connect Claude Code')
	await expect(command).toContainText('Bearer lt_')
	return z.string().parse(/Bearer (lt_[\w-]+)/.exec((await command.textContent()) ?? '')?.[1])
}

const McpReply = z.object({ result: z.object({ content: z.array(z.object({ text: z.string() })).nonempty() }) })
let rpcId = 0

// Calls an MCP tool as an agent would and returns its parsed JSON answer
export async function mcp(page: Page, key: string, name: string, args: Record<string, unknown>): Promise<unknown> {
	const res = await page.request.post('/mcp', {
		headers: { Authorization: `Bearer ${key}`, Accept: 'application/json, text/event-stream' },
		data: { jsonrpc: '2.0', id: ++rpcId, method: 'tools/call', params: { name, arguments: args } },
	})
	expect(res.ok()).toBe(true)
	return JSON.parse(McpReply.parse(await res.json()).result.content[0].text)
}

// Login and signup are rate limited per cf-connecting-ip (10/min). Locally every test shares one IP, so
// give each auth attempt its own. Cloudflare overwrites this header in production, so it only matters here.
export async function useFreshClientIp(page: Page): Promise<void> {
	const octet = () => Math.floor(Math.random() * 254) + 1
	await page.context().setExtraHTTPHeaders({ 'cf-connecting-ip': `10.${octet()}.${octet()}.${octet()}` })
}

export async function fillAuthForm(page: Page, email: string, password: string): Promise<void> {
	const emailInput = page.getByPlaceholder('Email')
	const passwordInput = page.getByPlaceholder('Password')
	await emailInput.waitFor({ state: 'visible' })
	await emailInput.fill(email)
	await expect(emailInput).toHaveValue(email)
	await passwordInput.fill(password)
	await expect(passwordInput).toHaveValue(password)
}

export async function login(page: Page, email = TEST_USER_EMAIL, password = TEST_USER_PASSWORD): Promise<void> {
	await useFreshClientIp(page)
	await page.goto('/login')
	await waitForHydration(page)
	await fillAuthForm(page, email, password)
	await page.getByRole('button', { name: 'Log In' }).click()
	await page.waitForURL(/\/tracker/, { timeout: 30_000 })
}

export async function signup(page: Page, email: string, password: string): Promise<void> {
	await useFreshClientIp(page)
	await page.goto('/signup')
	await waitForHydration(page)
	await fillAuthForm(page, email, password)
	await page.getByRole('button', { name: 'Create Account' }).click()
	await page.waitForURL(/\/tracker/, { timeout: 30_000 })
}

// A brand new account with no projects
export async function signupFreshUser(page: Page): Promise<{ email: string; password: string }> {
	const email = generateTestEmail()
	const password = TEST_USER_PASSWORD
	await signup(page, email, password)
	await page.waitForURL('/tracker/new')
	return { email, password }
}

export const PROJECT_URL = /\/tracker\/[a-z0-9]{10,}$/

// Creates a project via /tracker/new and returns its id from the board URL
export async function createProject(page: Page, name: string): Promise<string> {
	await page.goto('/tracker/new')
	await waitForHydration(page)
	await page.getByRole('button', { name: /Start from scratch/ }).click()
	await page.getByLabel('Project name').fill(name)
	await page.getByRole('button', { name: 'Create project' }).click()
	await page.waitForURL(PROJECT_URL, { timeout: 30_000 })
	return new URL(page.url()).pathname.split('/').pop() ?? ''
}
