import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { expect, test, type Page } from '@playwright/test'
import { z } from 'zod'
import { PROJECT_URL, signupFreshUser, waitForHydration } from '../utils/fixtures'

const PIVOTAL_EXPORT = path.resolve('e2e/fixtures/acme_web_20250320_0915.csv')

// The parts of the file a board shows; ids and exportedAt differ between projects by design
const ExportFile = z.object({
	format: z.literal('opentracker-export'),
	project: z.object({
		name: z.string(),
		iterationLength: z.number(),
		startWeekday: z.number(),
		pointScale: z.string(),
		estimateBugsAndChores: z.boolean(),
		velocity: z.number(),
		velocityWindow: z.number(),
		createdAt: z.string(),
	}),
	labels: z.array(z.object({ name: z.string(), color: z.string() })),
	epics: z.array(z.object({ label: z.string(), description: z.string().nullable(), createdAt: z.string() })),
	stories: z.array(
		z.object({
			id: z.string(),
			number: z.number(),
			title: z.string(),
			state: z.string(),
			points: z.number().nullable(),
			iteration: z.number().nullable(),
			position: z.number(),
			labels: z.array(z.string()),
			requester: z.string().nullable(),
			owners: z.array(z.string()),
			comments: z.array(z.object({ body: z.string(), createdAt: z.string() })),
			history: z.array(z.object({ field: z.string(), actor: z.string(), from: z.string().nullable() })),
		}),
	),
})
type ExportFile = z.infer<typeof ExportFile>

const board = (file: ExportFile) => ({
	project: { ...file.project, name: undefined },
	labels: file.labels,
	epics: file.epics,
	stories: file.stories.map(s => ({
		...s,
		id: undefined,
		comments: s.comments,
		history: s.history.filter(h => h.field !== 'imported'),
	})),
})

async function downloadExport(page: Page): Promise<{ text: string; file: ExportFile }> {
	const download = page.waitForEvent('download')
	await page.getByRole('link', { name: 'Export everything (JSON)' }).click()
	const file = await download
	expect(file.suggestedFilename()).toMatch(/^acme_web_\d{8}_\d{4}\.json$/)
	const text = await readFile(await file.path(), 'utf8')
	const raw: unknown = JSON.parse(text)
	return { text, file: ExportFile.parse(raw) }
}

test('exports a board as JSON and imports it into an identical project', async ({ page }) => {
	test.setTimeout(90_000)
	await signupFreshUser(page)
	await waitForHydration(page)
	await page.getByLabel('Start from a Pivotal Tracker export').setInputFiles(PIVOTAL_EXPORT)
	await page.getByRole('button', { name: 'Import 16 stories' }).click()
	await page.waitForURL(PROJECT_URL, { timeout: 30_000 })
	await waitForHydration(page)

	const { text, file: original } = await downloadExport(page)
	expect(original.stories).toHaveLength(16)

	await page.goto('/tracker/new')
	await waitForHydration(page)
	await page.getByLabel('Start from a Pivotal Tracker export').setInputFiles({
		name: 'acme_web.json',
		mimeType: 'application/json',
		buffer: Buffer.from(text),
	})
	await expect(page.getByText('16 stories, 1 epic, 11 labels, 10 comments')).toBeVisible()
	await expect(page.getByLabel('Project name')).toHaveValue('acme web')
	await page.getByLabel('Project name').fill('acme copy')
	await page.getByRole('button', { name: 'Import 16 stories' }).click()
	await page.waitForURL(PROJECT_URL, { timeout: 30_000 })
	await waitForHydration(page)

	await expect(page.getByRole('status').filter({ hasText: 'Imported' })).toHaveText(
		'Imported 16 stories, 1 epic, 11 labels, 10 comments.',
	)
	await expect(page.getByRole('button', { name: /^Icebox/ })).toHaveText(/Icebox\s*3/)
	const invoice = page.getByRole('button', { name: 'Story: Invoice PDF export' })
	await expect(invoice.getByRole('button', { name: 'Finish story' })).toBeVisible()
	await expect(invoice).toContainText('billing')
	await expect(page.getByRole('button', { name: /^Done/ })).toHaveText(/Done\s*5/)

	// The copy exports to the same board: numbers, order, states, labels, comments and history
	const response = await page.request.get(`${new URL(page.url()).pathname}/export.json`)
	expect(response.ok()).toBe(true)
	const copy = ExportFile.parse(await response.json())
	expect(copy.project.name).toBe('acme copy')
	expect(board(copy)).toEqual(board(original))
	for (const [i, story] of copy.stories.entries()) {
		expect(story.history.find(h => h.field === 'imported')?.from).toBe(original.stories[i].id)
	}
})
