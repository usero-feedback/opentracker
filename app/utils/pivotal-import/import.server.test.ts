import { describe, expect, it } from 'vitest'
import fixture from '../../../e2e/fixtures/acme_web_20250320_0915.csv?raw'
import { chunkStories, MAX_BLOCKERS_PER_REQUEST, MAX_INSERTS_PER_REQUEST, splitEvery } from './chunks'
import { computeVelocity, fixedCalendar } from '../iterations'
import { countingClient, createTestDb } from '~/test/d1'
import { listEpics } from '../epics.server'
import { createTrackerDb } from '../tracker-db.server'
import {
	importBlockers,
	importedProjectFields,
	importEpics,
	ImportRejectedError,
	ImportRequestSchema,
	importStories,
	placement,
	startImport,
} from './import.server'
import { buildImportPlan, linkToImported } from './mapping'
import { parsePivotalCsv } from './pivotal'

const NOW = new Date('2026-12-17T12:00:00Z')

const blockerLinks = (stories: ReadonlyArray<{ number: number; blockedBy: number[] }>) =>
	stories.flatMap(s => s.blockedBy.map(blockedBy => ({ story: s.number, blockedBy })))

describe('placement', () => {
	const calendar = fixedCalendar(new Date('2024-01-01T00:00:00Z'), 7)

	it('keeps icebox stories out of every iteration', () => {
		expect(placement({ state: 'unscheduled', acceptedAt: null }, calendar, NOW)).toEqual({ iteration: null, acceptedAt: null })
	})

	it('puts work in progress in the current iteration', () => {
		// 2026-12-17 is day 1081 of a calendar starting 2024-01-01, so iteration 155
		expect(placement({ state: 'started', acceptedAt: null }, calendar, NOW)).toEqual({ iteration: 155, acceptedAt: null })
	})

	it('files accepted stories under the iteration they were accepted in', () => {
		const result = placement({ state: 'accepted', acceptedAt: '2025-02-27T00:00:00.000Z' }, calendar, NOW)
		expect(result.iteration).toBe(61)
		expect(result.acceptedAt?.toISOString()).toBe('2025-02-27T00:00:00.000Z')
	})

	it('accepts now when the export had no accept date', () => {
		expect(placement({ state: 'accepted', acceptedAt: null }, calendar, NOW)).toEqual({ iteration: 155, acceptedAt: NOW })
	})
})

describe('importedProjectFields', () => {
	const input = { projectStart: '2024-01-01T00:00:00.000Z', iterationLength: 7, velocity: 12 }

	it("sets Pivotal's average as the initial velocity, never a manual override", () => {
		const fields = importedProjectFields(input, NOW)
		expect(fields.velocity).toBe(12)
		expect(fields).not.toHaveProperty('velocityOverride')
	})

	it("starts the project on Pivotal's current iteration, keeping its weekday", () => {
		// Iteration 155 of a calendar starting Mon 2024-01-01 starts Mon 2026-12-14
		expect(importedProjectFields(input, NOW).createdAt?.toISOString()).toBe('2026-12-14T00:00:00.000Z')
	})

	it('leaves the defaults when the export has no calendar or velocity', () => {
		expect(importedProjectFields({ projectStart: null, iterationLength: null, velocity: null }, NOW)).toEqual({
			createdAt: undefined,
			iterationLength: undefined,
			velocity: undefined,
			pointScale: 'powers',
			estimateBugsAndChores: false,
		})
	})

	it("keeps imported accepts out of the project's own velocity", () => {
		const { createdAt, velocity } = importedProjectFields(input, NOW)
		if (!createdAt || !velocity) throw new Error('expected a calendar and velocity')
		const history = [{ points: 40, acceptedAt: new Date('2026-12-01T00:00:00Z') }]
		const later = new Date('2027-01-20T00:00:00Z')
		const options = { calendar: fixedCalendar(createdAt, 7), now: later, initialVelocity: velocity }
		expect(computeVelocity(history, options)).toBe(12)
	})
})

describe('ImportRequestSchema', () => {
	const plan = buildImportPlan(parsePivotalCsv(fixture), NOW)

	it('accepts what the client sends for a real export', () => {
		const start = {
			type: 'start',
			name: 'acme web',
			projectStart: plan.projectStart,
			iterationLength: plan.iterationLength,
			velocity: plan.velocity,
			labels: plan.labels,
			nextStoryNumber: plan.stories.length + 1,
		}
		expect(ImportRequestSchema.safeParse({ type: 'epics', projectId: 'p1', importToken: 't', epics: plan.epics }).success).toBe(
			true,
		)
		expect(ImportRequestSchema.safeParse(start).success).toBe(true)
		for (const stories of chunkStories(plan.stories)) {
			expect(ImportRequestSchema.safeParse({ type: 'stories', projectId: 'p1', importToken: 't', stories }).success).toBe(true)
			expect(ImportRequestSchema.safeParse({ type: 'stories', projectId: 'p1', stories }).success).toBe(false)
		}
		expect(ImportRequestSchema.safeParse({ type: 'abort', projectId: 'p1', importToken: 't' }).success).toBe(true)
		expect(ImportRequestSchema.safeParse({ type: 'abort', projectId: 'p1' }).success).toBe(false)
	})

	it('rejects a release with points, an unknown state and an empty chunk', () => {
		const [story] = plan.stories
		const bad = [
			{ ...story, type: 'release', points: 2 },
			{ ...story, state: 'doing' },
		]
		for (const s of bad)
			expect(ImportRequestSchema.safeParse({ type: 'stories', projectId: 'p1', importToken: 't', stories: [s] }).success).toBe(
				false,
			)
		expect(ImportRequestSchema.safeParse({ type: 'stories', projectId: 'p1', importToken: 't', stories: [] }).success).toBe(false)
	})

	it('rejects a chunk over the D1 query budget', () => {
		const many = Array.from({ length: 3000 }, () => plan.stories[0])
		expect(ImportRequestSchema.safeParse({ type: 'stories', projectId: 'p1', importToken: 't', stories: many }).success).toBe(
			false,
		)
	})
})

describe('importStories point scale', () => {
	it("saves estimates on the project's scale and refuses a chunk with points off it", async () => {
		const { prisma, dispose } = await createTestDb()
		try {
			const secret = 'test-secret'
			const user = await prisma.user.create({ data: { email: 'scale@example.com', password: 'x' } })
			const start = {
				type: 'start' as const,
				name: 'Fib',
				projectStart: null,
				iterationLength: null,
				velocity: null,
				nextStoryNumber: 2,
			}
			const fib = await startImport(prisma, user.id, { ...start, pointScale: 'fibonacci', labels: [] }, secret, NOW)
			const [story] = buildImportPlan(parsePivotalCsv(fixture), NOW).stories
			const feature = { ...story, type: 'feature' as const, labels: [], comments: [] }
			const auth = { secret, token: fib.importToken }

			await importStories(prisma, user.id, fib.projectId, [{ ...feature, points: 5 }], auth, NOW)
			expect((await prisma.story.findFirstOrThrow({ where: { projectId: fib.projectId } })).points).toBe(5)
			await expect(importStories(prisma, user.id, fib.projectId, [{ ...feature, points: 4 }], auth, NOW)).rejects.toThrow(
				ImportRejectedError,
			)
			await expect(
				importStories(prisma, user.id, fib.projectId, [{ ...feature, type: 'bug', points: 2 }], auth, NOW),
			).rejects.toThrow(/doesn't estimate bugs/)
		} finally {
			await prisma.$disconnect()
			await dispose()
		}
	})
})

describe('importEpics', () => {
	it("creates each epic on the label its stories carry, in the file's order", async () => {
		const { prisma, dispose } = await createTestDb()
		try {
			const secret = 'test-secret'
			const user = await prisma.user.create({ data: { email: 'epics@example.com', password: 'x' } })
			const [story] = buildImportPlan(parsePivotalCsv(fixture), NOW).stories
			// Past one insert, and past the 98 values D1 binds in a query
			const count = 120
			const epics = Array.from({ length: count }, (_, i) => ({ label: `epic ${count - i}`, description: '', createdAt: null }))
			const start = {
				type: 'start' as const,
				name: 'Epics',
				projectStart: null,
				iterationLength: null,
				velocity: null,
				nextStoryNumber: 2,
			}
			const input = { ...start, labels: epics.map(e => e.label) }
			const { projectId, importToken } = await startImport(prisma, user.id, input, secret, NOW)
			await importEpics(prisma, user.id, projectId, [...epics, epics[0]], { secret, token: importToken }, NOW)
			const feature = { ...story, points: null, labels: [`epic ${count}`] }
			await importStories(prisma, user.id, projectId, [feature], { secret, token: importToken }, NOW)

			const saved = await listEpics(prisma, projectId, { estimateBugsAndChores: false })
			expect(saved.map(e => e.name)).toEqual(epics.map(e => e.label))
			expect(saved[0].description).toBeNull()
			expect(Object.values(saved[0].progress.stories).reduce((sum, n) => sum + n, 0)).toBe(1)
			expect(await prisma.label.count({ where: { projectId } })).toBe(count)
		} finally {
			await prisma.$disconnect()
			await dispose()
		}
	})
})

describe('importStories numbers', () => {
	const start = {
		type: 'start' as const,
		name: 'Acme',
		projectStart: null,
		iterationLength: null,
		velocity: null,
		pointScale: 'fibonacci' as const,
		estimateBugsAndChores: true,
	}
	const secret = 'test-secret'

	it('keeps the numbers the file was given when a story is filed mid-import, so TR-n names the right one (audit B3)', async () => {
		const plan = buildImportPlan(parsePivotalCsv(fixture), NOW)
		const { prisma, dispose } = await createTestDb()
		try {
			const user = await prisma.user.create({ data: { email: 'import@example.com', password: 'x' } })
			const nextStoryNumber = plan.stories.length + 1
			const input = { ...start, labels: plan.labels, nextStoryNumber }
			const { projectId, importToken } = await startImport(prisma, user.id, input, secret, NOW)
			const auth = { secret, token: importToken }
			await importStories(prisma, user.id, projectId, plan.stories.slice(0, 5), auth, NOW)
			const filed = await createTrackerDb(prisma, projectId).createStory({
				title: 'Filed during the import',
				description: '',
				type: 'chore',
				state: 'unscheduled',
				points: null,
				priority: false,
				iteration: null,
				deadline: null,
				labels: [],
			})
			await importStories(prisma, user.id, projectId, plan.stories.slice(5), auth, NOW)
			await importBlockers(prisma, user.id, projectId, blockerLinks(plan.stories), auth, NOW)

			expect(filed.number).toBe(nextStoryNumber)
			const blocker = await prisma.story.findFirstOrThrow({ where: { projectId, title: 'CSV export of invoices' } })
			expect(blocker.pivotalId).toBe('187000109')
			const invoice = await prisma.story.findFirstOrThrow({ where: { projectId, title: 'Invoice PDF export' } })
			expect(invoice.blockedReason).toBeNull()
			const linked = await prisma.storyBlocker.findMany({ where: { projectId }, select: { storyId: true, blockerId: true } })
			expect(linked).toEqual([{ storyId: invoice.id, blockerId: blocker.id }])

			// Sent twice, naming a story that isn't there, or closing a loop: left out, and the rest still goes in
			const odd = [
				{ story: invoice.number, blockedBy: blocker.number },
				{ story: invoice.number, blockedBy: 9999 },
				{ story: blocker.number, blockedBy: invoice.number },
				{ story: invoice.number, blockedBy: invoice.number },
				{ story: filed.number, blockedBy: invoice.number },
			]
			expect(await importBlockers(prisma, user.id, projectId, odd, auth, NOW)).toEqual({ imported: 1 })
			await expect(importBlockers(prisma, user.id, projectId, odd, { secret, token: 'made up' }, NOW)).rejects.toThrow(
				'not found',
			)
			expect(await prisma.storyEvent.count({ where: { projectId, field: 'created', actorLabel: 'import' } })).toBe(
				plan.stories.length,
			)
			// Nothing left for the backfill of older imports
			expect((await prisma.project.findUniqueOrThrow({ where: { id: projectId } })).pivotalIdsFrom).toBeNull()
		} finally {
			await prisma.$disconnect()
			await dispose()
		}
	})

	it('imports thousands of linked stories with every chunk inside its query budget', async () => {
		const count = 3000
		const link = (i: number) => `https://www.pivotaltracker.com/story/show/${187000000 + i}`
		const rows = Array.from(
			{ length: count },
			(_, i) =>
				`${187000000 + i},Story ${i},api,feature,1,${i % 2 ? 'accepted' : 'unstarted'},p1 - High,"May 1, 2024","May 3, 2024",After ${link((i + 1) % count)},${link(i)},#${187000000 + ((i + 1) % count)},unresolved,https://github.com/a/b/pull/${i},"Like ${link((i + 2) % count)} (Ana - May 2, 2024)"`,
		)
		const header =
			'Id,Title,Labels,Type,Estimate,Current State,Priority,Created at,Accepted at,Description,URL,Blocker,Blocker Status,Pull Request,Comment'
		const plan = buildImportPlan(parsePivotalCsv([header, ...rows].join('\n')), NOW)
		expect(plan.summary.links).toBe(count * 2)
		const { stories } = linkToImported(plan, number => `https://t.example/tracker/p1?story=${number}`)

		const { prisma, db, dispose } = await createTestDb()
		const counter = countingClient(db)
		try {
			const user = await prisma.user.create({ data: { email: 'big@example.com', password: 'x' } })
			const input = { ...start, labels: plan.labels, nextStoryNumber: count + 1 }
			const { projectId, importToken } = await startImport(prisma, user.id, input, secret, NOW)
			const chunks = chunkStories(stories)
			expect(chunks.length).toBeGreaterThan(1)
			for (const chunk of chunks) {
				counter.reset()
				await importStories(counter.client, user.id, projectId, chunk, { secret, token: importToken }, NOW)
				// Its access, label and member reads come on top of the inserts
				expect(counter.count()).toBeLessThanOrEqual(MAX_INSERTS_PER_REQUEST + 10)
			}
			// Each waits for the next; the last would close the ring, so that one stays text
			for (const chunk of splitEvery(blockerLinks(stories), MAX_BLOCKERS_PER_REQUEST)) {
				counter.reset()
				await importBlockers(counter.client, user.id, projectId, chunk, { secret, token: importToken }, NOW)
				expect(counter.count()).toBeLessThan(80)
			}
			expect(await prisma.storyBlocker.count({ where: { projectId } })).toBe(count - 1)
			expect(await prisma.story.findFirstOrThrow({ where: { projectId, number: count } })).toMatchObject({
				blockedReason: 'TR-1',
			})
			expect(await prisma.story.count({ where: { projectId, pivotalId: { not: null } } })).toBe(count)
			expect(await prisma.story.findFirstOrThrow({ where: { projectId, pivotalId: '187000000' } })).toMatchObject({
				number: 1,
				blockedReason: null,
				description: expect.stringMatching(/^After https:\/\/t\.example\/tracker\/p1\?story=2\n/),
			})
		} finally {
			await counter.client.$disconnect()
			await prisma.$disconnect()
			await dispose()
		}
	}, 120_000)
})
