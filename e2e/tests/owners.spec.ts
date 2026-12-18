import { test, expect, type Browser, type Locator, type Page, type Request } from '@playwright/test'
import {
	boardActionSaved,
	createProject,
	generateTestEmail,
	isCommentsLoad,
	isPageLoad,
	signupFreshUser,
	TEST_USER_PASSWORD,
	useFreshClientIp,
	waitForHydration,
} from '../utils/fixtures'

const story = (page: Page, title: string): Locator => page.getByRole('button', { name: `Story: ${title}` })
const nameOf = (email: string) => email.slice(0, email.indexOf('@'))

async function addToCurrent(page: Page, title: string) {
	await page.locator('[aria-label="Add story to Current"]:visible').first().click()
	const dialog = page.getByRole('dialog', { name: 'Add Story' })
	await dialog.locator('#title').fill(title)
	const created = boardActionSaved(page, 'create')
	await dialog.getByRole('button', { name: 'Add to Current' }).click()
	await created
	await expect(story(page, title)).toBeVisible()
}

async function inviteMember(page: Page, projectId: string, email: string): Promise<string> {
	await page.goto(`/tracker/${projectId}/members`)
	await waitForHydration(page)
	await page.locator('#invite-email').fill(email)
	await page.locator('#invite-role').selectOption('member')
	await page.getByRole('button', { name: 'Invite', exact: true }).click()
	const link = page.getByRole('textbox', { name: `Invite link for ${email}` })
	await expect(link).toHaveValue(/\/invite\/[A-Za-z0-9_-]+$/)
	return link.inputValue()
}

async function joinAsNewUser(browser: Browser, link: string, projectId: string) {
	const context = await browser.newContext({ baseURL: test.info().project.use.baseURL })
	const page = await context.newPage()
	await useFreshClientIp(page)
	await page.goto(link)
	await page.waitForURL(/\/signup\?/)
	await waitForHydration(page)
	await page.getByPlaceholder('Password').fill(TEST_USER_PASSWORD)
	await page.getByRole('button', { name: 'Create Account' }).click()
	await page.waitForURL(/\/invite\//, { timeout: 15000 })
	await waitForHydration(page)
	await page.getByRole('button', { name: /^Join / }).click()
	await page.waitForURL(new RegExp(`/tracker/${projectId}$`), { timeout: 15000 })
	await waitForHydration(page)
	return { page, close: () => context.close() }
}

const myWork = (page: Page) => page.getByRole('button', { name: /^My work/ }).first()

test.describe('Story owners and My work', () => {
	test('starting makes you the owner, My work lists it, the owner can be handed over, and the public sees initials only', async ({
		page,
		browser,
	}) => {
		test.setTimeout(120_000)
		const { email: ownerEmail } = await signupFreshUser(page)
		const projectId = await createProject(page, 'Pairing board')
		await waitForHydration(page)
		await addToCurrent(page, 'Pair on checkout')

		const memberEmail = generateTestEmail()
		const member = await joinAsNewUser(browser, await inviteMember(page, projectId, memberEmail), projectId)
		const guest = await browser.newContext({ baseURL: test.info().project.use.baseURL })
		try {
			await page.goto(`/tracker/${projectId}`)
			await waitForHydration(page)
			const card = story(page, 'Pair on checkout')
			await expect(card.getByTestId('owners')).toHaveCount(0)
			await expect(myWork(page)).toContainText('0')

			// Start: nobody owned it, so now I do
			const estimated = boardActionSaved(page, 'update')
			await card.getByRole('button', { name: 'Estimate 2 points' }).click()
			await estimated
			const started = boardActionSaved(page, 'transition')
			await card.getByRole('button', { name: 'Start story' }).click()
			await started
			await expect(card.getByTestId('owners')).toHaveAttribute('aria-label', `Owned by ${nameOf(ownerEmail)}`)

			// My work lists it under Started, and a click opens it on the board
			await expect(myWork(page)).toContainText('1')
			await myWork(page).click()
			const startedGroup = page.getByTestId('my-work-started')
			await expect(startedGroup.getByRole('button', { name: 'Story: Pair on checkout' })).toBeVisible()
			await startedGroup.getByRole('button', { name: 'Story: Pair on checkout' }).click()
			await expect(page.getByRole('button', { name: 'Add owner' })).toBeVisible()
			await expect(page.getByRole('button', { name: 'Close story' })).toBeVisible()

			// Hand it to the member: add them with the picker, then take myself off
			await page.getByRole('button', { name: 'Add owner' }).click()
			const picker = page.getByRole('combobox', { name: 'Owners' })
			await picker.fill(nameOf(memberEmail).slice(-6))
			await expect(page.getByRole('option')).toHaveCount(1)
			const added = boardActionSaved(page, 'addOwner')
			await picker.press('Enter')
			await added
			await picker.press('Escape')
			await expect(picker).toHaveCount(0)
			await expect(page.getByRole('button', { name: 'Close story' })).toBeVisible()
			const removed = boardActionSaved(page, 'removeOwner')
			await page.getByRole('button', { name: `Remove owner ${nameOf(ownerEmail)}` }).click()
			await removed
			await expect(card.getByTestId('owners')).toHaveAttribute('aria-label', `Owned by ${nameOf(memberEmail)}`)
			await expect(myWork(page)).toContainText('0')

			// The member's My work has it now
			await member.page.reload()
			await waitForHydration(member.page)
			await expect(myWork(member.page)).toContainText('1')
			await myWork(member.page).click()
			await expect(member.page.getByTestId('my-work-started')).toContainText('Pair on checkout')

			// Public: initials, never a name or an email
			await page.getByRole('button', { name: 'Close story' }).click()
			await page.getByRole('button', { name: /^Sharing/ }).click()
			const toggle = page.getByRole('dialog', { name: 'Sharing' }).getByRole('switch', { name: 'Public project' })
			const shared = page.waitForResponse(
				r => r.request().method() === 'POST' && (r.request().postData() ?? '').includes('setPublic'),
			)
			await toggle.click()
			await shared
			const visitor = await guest.newPage()
			await visitor.goto(`/tracker/${projectId}`)
			await waitForHydration(visitor)
			const seen = story(visitor, 'Pair on checkout')
			const initials = seen.getByTestId('owners')
			await expect(initials).toHaveAttribute('aria-label', /^Owned by [A-Z0-9?]{1,2}$/)
			await expect(myWork(visitor)).toHaveCount(0)
			await seen.click()
			await expect(visitor.getByText('Owners', { exact: true })).toBeVisible()
			const html = await visitor.content()
			expect(html).not.toContain(nameOf(memberEmail))
			expect(html).not.toContain(memberEmail)
		} finally {
			await guest.close()
			await member.close()
		}
	})

	test('changes made while comments and the board are still loading keep every owner and the last requester', async ({
		page,
		browser,
	}) => {
		test.setTimeout(120_000)
		const { email: ownerEmail } = await signupFreshUser(page)
		const projectId = await createProject(page, 'Slow board')
		await waitForHydration(page)
		await addToCurrent(page, 'Slow handover')
		const memberEmail = generateTestEmail()
		const member = await joinAsNewUser(browser, await inviteMember(page, projectId, memberEmail), projectId)
		await member.close()
		const [me, them] = [nameOf(ownerEmail), nameOf(memberEmail)]
		const owners = story(page, 'Slow handover').getByTestId('owners')

		await page.goto(`/tracker/${projectId}`)
		await waitForHydration(page)

		const comments = Promise.withResolvers<void>()
		const board = Promise.withResolvers<void>()
		const isFirstComments = (r: Request) => isCommentsLoad(r) || (r.postData() ?? '').includes('getComments')
		await page.route(/\.data/, async route => {
			if (isFirstComments(route.request())) await comments.promise
			else if (isPageLoad(route.request())) await board.promise
			await route.continue().catch(() => {})
		})
		const opening = page.waitForRequest(isFirstComments)
		await story(page, 'Slow handover').click()
		await opening

		const pick = async (field: string, name: string) => {
			const picker = page.getByRole('combobox', { name: field })
			await picker.fill(name)
			await expect(page.getByRole('option')).toHaveCount(1)
			await picker.press('Enter')
		}
		await page.getByRole('button', { name: 'Add owner' }).click()
		await pick('Owners', me)
		await expect(owners).toHaveAttribute('aria-label', `Owned by ${me}`)
		const reloading = page.waitForRequest(isPageLoad)
		await pick('Owners', them)
		await page.getByRole('combobox', { name: 'Owners' }).press('Escape')
		await reloading

		// The comments land between the save and its reload
		comments.resolve()
		await page.waitForTimeout(600)
		await expect(owners).toHaveAttribute('aria-label', `Owned by ${me}, ${them}`)

		// Their requester is changed and changed back before the board has reloaded
		const requester = page.getByRole('button', { name: /^Requester: / })
		for (const name of [them, me]) {
			const saved = page.waitForResponse(r => (r.request().postData() ?? '').includes('setRequester'))
			await requester.click()
			await pick('Requester', name)
			await saved
			await expect(requester).toHaveAccessibleName(`Requester: ${name}. Change requester`)
		}

		board.resolve()
		await page.getByRole('button', { name: `Remove owner ${me}` }).click()
		await expect(owners).toHaveAttribute('aria-label', `Owned by ${them}`)
		await page.unrouteAll({ behavior: 'ignoreErrors' })
		await page.waitForLoadState('networkidle')
		await page.reload()
		await waitForHydration(page)
		await expect(owners).toHaveAttribute('aria-label', `Owned by ${them}`)
		await story(page, 'Slow handover').click()
		await expect(requester).toHaveAccessibleName(`Requester: ${me}. Change requester`)
	})
})
