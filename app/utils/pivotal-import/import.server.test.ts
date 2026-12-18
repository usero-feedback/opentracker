import { describe, expect, it, vi } from 'vitest'
import fixture from '../../../e2e/fixtures/acme_web_20250320_0915.csv?raw'
import { chunkStories, EVENT_ROWS_PER_INSERT } from './chunks'
import { computeVelocity, fixedCalendar } from '../iterations'
import { createTestDb } from '~/test/d1'
import { listEpics } from '../epics.server'
import { createTrackerDb } from '../tracker-db.server'
import {
	importedProjectFields,
	ImportRejectedError,
	ImportRequestSchema,
	importStories,
	linkImportedBlockers,
	placement,
	startImport,
} from './import.server'
import { buildImportPlan } from './mapping'
import { parsePivotalCsv } from './pivotal'

const NOW = new Date('2026-12-17T12:00:00Z')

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
		}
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
			const start = { type: 'start' as const, name: 'Fib', projectStart: null, iterationLength: null, velocity: null }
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

describe('startImport epics', () => {
	it("creates each epic on the label its stories carry, in the file's order", async () => {
		const { prisma, dispose } = await createTestDb()
		try {
			const secret = 'test-secret'
			const user = await prisma.user.create({ data: { email: 'epics@example.com', password: 'x' } })
			const [story] = buildImportPlan(parsePivotalCsv(fixture), NOW).stories
			// Past one insert, and past the 98 values D1 binds in a query
			const count = 120
			const epics = Array.from({ length: count }, (_, i) => ({ label: `epic ${count - i}`, description: '', createdAt: null }))
			const start = { type: 'start' as const, name: 'Epics', projectStart: null, iterationLength: null, velocity: null }
			const input = { ...start, labels: [`epic ${count}`], epics: [...epics, epics[0]] }
			const { projectId, importToken } = await startImport(prisma, user.id, input, secret, NOW)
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

describe('linkImportedBlockers', () => {
	it('writes the history of a large links step in a few chunked inserts, not one per story', async () => {
		const { prisma, dispose } = await createTestDb()
		try {
			const secret = 'test-secret'
			const user = await prisma.user.create({ data: { email: 'links@example.com', password: 'x' } })
			const start = { type: 'start' as const, name: 'Links', projectStart: null, iterationLength: null, velocity: null }
			const { projectId, importToken } = await startImport(prisma, user.id, { ...start, labels: [] }, secret, NOW)
			const count = 200
			await prisma.story.createMany({
				data: Array.from({ length: count }, (_, i) => ({
					projectId,
					number: i + 1,
					title: `Story ${i + 1}`,
					type: 'feature',
					blockedReason: `Waiting on #${9000 + i}`,
				})),
			})
			const numbers = Array.from({ length: count }, (_, i) => ({ pivotalId: String(9000 + i), number: i + 1 }))
			const inserts = vi.spyOn(prisma.storyEvent, 'createMany')

			expect(await linkImportedBlockers(prisma, user.id, projectId, numbers, { secret, token: importToken }, NOW)).toEqual({
				linked: count,
			})
			expect(inserts.mock.calls.length).toBe(Math.ceil(count / EVENT_ROWS_PER_INSERT))
			expect(await prisma.storyEvent.count({ where: { projectId, field: 'blockedReason', actorLabel: 'import' } })).toBe(count)
		} finally {
			await prisma.$disconnect()
			await dispose()
		}
	}, 30_000)

	it('links blockers to the numbers stories got, even when a story created mid-import leaves a gap (audit B3)', async () => {
		const plan = buildImportPlan(parsePivotalCsv(fixture), NOW)
		const { prisma, dispose } = await createTestDb()
		try {
			const secret = 'test-secret'
			const user = await prisma.user.create({ data: { email: 'import@example.com', password: 'x' } })
			const start = {
				type: 'start' as const,
				name: 'Acme',
				projectStart: null,
				iterationLength: null,
				velocity: null,
				pointScale: plan.pointScale,
				estimateBugsAndChores: plan.estimateBugsAndChores,
			}
			const { projectId, importToken } = await startImport(prisma, user.id, { ...start, labels: plan.labels }, secret, NOW)
			const auth = { secret, token: importToken }
			const blocked = plan.stories.findIndex(s => s.title === 'Invoice PDF export')
			const blocker = plan.stories.findIndex(s => s.title === 'CSV export of invoices')
			// The blocked story goes in the first chunk and its blocker in the second, with a live story numbered in between
			const split = Math.min(blocked, blocker) + 1
			expect(blocked).toBeLessThan(split)

			const first = await importStories(prisma, user.id, projectId, plan.stories.slice(0, split), auth, NOW)
			await createTrackerDb(prisma, projectId).createStory({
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
			const second = await importStories(prisma, user.id, projectId, plan.stories.slice(split), auth, NOW)
			const numbers = [...first.numbers, ...second.numbers]
			await linkImportedBlockers(prisma, user.id, projectId, numbers, auth, NOW)

			const csvExport = await prisma.story.findFirstOrThrow({ where: { projectId, title: 'CSV export of invoices' } })
			expect(csvExport.number).toBe(blocker + 2)
			const invoice = await prisma.story.findFirstOrThrow({ where: { projectId, title: 'Invoice PDF export' } })
			expect(invoice.blockedReason).toBe(`TR-${csvExport.number}`)
			expect(numbers).toContainEqual({ pivotalId: '187000109', number: csvExport.number })

			// History names the import for the story it created and the link it rewrote
			const events = await prisma.storyEvent.findMany({
				where: { storyId: invoice.id },
				orderBy: { createdAt: 'asc' },
				select: { field: true, actorLabel: true, actorUserId: true, newValue: true },
			})
			expect(events[0]).toEqual({ field: 'created', actorLabel: 'import', actorUserId: null, newValue: 'Invoice PDF export' })
			expect(events).toContainEqual({
				field: 'blockedReason',
				actorLabel: 'import',
				actorUserId: null,
				newValue: `TR-${csvExport.number}`,
			})
			expect(await prisma.storyEvent.count({ where: { projectId, field: 'created', actorLabel: 'import' } })).toBe(
				plan.stories.length,
			)
		} finally {
			await prisma.$disconnect()
			await dispose()
		}
	})
})
