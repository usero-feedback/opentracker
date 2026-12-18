import { PrismaD1 } from '@prisma/adapter-d1'
import { PrismaClient } from '@prisma/client'
import type { AppLoadContext } from 'react-router'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { loader as exportLoader } from '~/routes/tracker.$projectId_.export[.]json'
import { sessionCookie, testContext } from '~/test/context'
import { createTestDb } from '~/test/d1'
import { chunkExportStories, exportInsertCount, MAX_INSERTS_PER_REQUEST } from '../pivotal-import/chunks'
import { ImportNotFoundError } from '../pivotal-import/import.server'
import { EXPORT_PAGE, EXPORT_PROJECT_SELECT, projectExportPieces } from './export.server'
import { type ExportStory, nextNumberAfter, type ProjectExport, readProjectExport } from './format'
import { ExportImportRequestSchema, importExportStories, startExportImport, UNMATCHED_ACTOR_ID } from './import.server'

const SECRET = 'test-secret'
const NOW = new Date('2026-12-18T09:00:00Z')

let prisma: PrismaClient
let db: Awaited<ReturnType<typeof createTestDb>>
let context: AppLoadContext
const owner = { id: '', email: 'owner@example.com' }
const stranger = { id: '', email: 'stranger@example.com' }

beforeAll(async () => {
	db = await createTestDb()
	prisma = db.prisma
	context = testContext(db.db)
	const [a, b] = await Promise.all([
		prisma.user.create({ data: { email: owner.email, password: 'x' } }),
		prisma.user.create({ data: { email: stranger.email, password: 'x' } }),
	])
	owner.id = a.id
	stranger.id = b.id
})

afterAll(async () => {
	await prisma.$disconnect()
	await db.dispose()
})

async function exportProject(projectId: string, client = prisma): Promise<{ text: string; file: ProjectExport }> {
	const project = await client.project.findUniqueOrThrow({ where: { id: projectId }, select: EXPORT_PROJECT_SELECT })
	let text = ''
	for await (const piece of projectExportPieces(client, project, NOW)) text += piece
	const raw: unknown = JSON.parse(text)
	return { text, file: readProjectExport(raw) }
}

/** Runs the import the way /tracker/new does: start, then one request per chunk. */
async function importFile(
	file: ProjectExport,
	user: { id: string; email: string },
	options: { name?: string; client?: PrismaClient; afterChunk?: () => void } = {},
): Promise<string> {
	const client = options.client ?? prisma
	const start = ExportImportRequestSchema.parse({
		type: 'startExport',
		name: options.name ?? file.project.name,
		project: { ...file.project, nextStoryNumber: nextNumberAfter(file) },
		labels: file.labels,
	})
	if (start.type !== 'startExport') throw new Error('expected a start request')
	const { projectId, importToken } = await startExportImport(client, user.id, start, SECRET, NOW)
	for (const stories of chunkExportStories(file.stories)) {
		const chunk = ExportImportRequestSchema.parse({ type: 'exportStories', projectId, importToken, stories })
		if (chunk.type !== 'exportStories') throw new Error('expected a chunk')
		await importExportStories(client, user, projectId, chunk.stories, { secret: SECRET, token: importToken }, NOW)
		options.afterChunk?.()
	}
	return projectId
}

/** A Prisma client over the test D1 that counts the statements it sends. */
function countingClient(): { client: PrismaClient; count: () => number; reset: () => void } {
	let statements = 0
	const target = db.db
	const counted = new Proxy(target, {
		get(obj, prop) {
			if (prop === 'prepare') {
				return (sql: string) => {
					statements++
					return obj.prepare(sql)
				}
			}
			const value: unknown = Reflect.get(obj, prop)
			return typeof value === 'function' ? value.bind(obj) : value
		},
	})
	const client = new PrismaClient({ adapter: new PrismaD1(counted) })
	return { client, count: () => statements, reset: () => (statements = 0) }
}

/** A board with every kind of story, comment and history row the export has to carry. */
async function seedProject(userId: string): Promise<string> {
	const project = await prisma.project.create({
		data: {
			name: 'Round trip',
			userId,
			velocity: 7,
			velocityOverride: 9,
			iterationLength: 14,
			nextStoryNumber: 40,
			createdAt: new Date('2025-01-06T00:00:00Z'),
		},
	})
	const key = await prisma.apiKey.upsert({
		where: { userId_name: { userId, name: 'claude-laptop' } },
		create: { userId, name: 'claude-laptop', keyHash: `h-${userId}`, prefix: 'lt_' },
		update: {},
	})
	const [ux, api] = await Promise.all([
		prisma.label.create({ data: { projectId: project.id, name: 'ux', color: '#f87171' } }),
		prisma.label.create({ data: { projectId: project.id, name: 'api', color: '#60a5fa' } }),
	])
	const base = { projectId: project.id, createdAt: new Date('2025-02-01T10:00:00Z'), updatedAt: new Date('2025-03-01T10:00:00Z') }
	const stories = await Promise.all([
		prisma.story.create({
			data: { ...base, number: 1, title: 'Icebox idea', type: 'feature', state: 'unscheduled', position: 2.5 },
		}),
		prisma.story.create({
			data: {
				...base,
				number: 3,
				title: 'Started by an agent',
				description: '- [ ] Ship it\n\n**Blockers**\nTR-1',
				type: 'bug',
				state: 'started',
				points: 2,
				priority: true,
				iteration: 30,
				position: -1,
				startedAt: new Date('2025-02-02T00:00:00Z'),
				startedByKeyId: key.id,
				blockedReason: 'Waiting on TR-1',
				proofUrl: 'https://github.com/o/r/pull/1',
				labels: { create: [{ labelId: ux.id }, { labelId: api.id }] },
			},
		}),
		prisma.story.create({
			data: {
				...base,
				number: 7,
				title: 'Accepted work',
				type: 'chore',
				state: 'accepted',
				points: 8,
				iteration: 3,
				position: 1,
				acceptedAt: new Date('2025-02-10T12:00:00Z'),
			},
		}),
		prisma.story.create({
			data: { ...base, number: 12, title: 'v1.0', type: 'release', state: 'unstarted', deadline: '2025-06-30', position: 4 },
		}),
	])
	const [, started] = stories
	const same = new Date('2025-02-03T00:00:00.000Z')
	await prisma.comment.createMany({
		data: [
			{ id: `${project.id}-c-b`, storyId: started.id, content: 'Second, same millisecond', createdAt: same },
			{ id: `${project.id}-c-a`, storyId: started.id, content: 'First, same millisecond', createdAt: same },
			{ id: `${project.id}-c-c`, storyId: started.id, content: 'Later', createdAt: new Date('2025-02-04T00:00:00Z') },
		],
	})
	const event = { storyId: started.id, projectId: project.id, createdAt: same }
	await prisma.storyEvent.createMany({
		data: [
			{ ...event, id: `${project.id}-e-a`, actorLabel: 'import', field: 'created', newValue: 'Started by an agent' },
			{ ...event, id: `${project.id}-e-b`, actorUserId: userId, actorLabel: owner.email, field: 'points', newValue: '2' },
			{
				...event,
				id: `${project.id}-e-c`,
				actorUserId: userId,
				actorKeyId: key.id,
				actorLabel: 'claude-laptop',
				field: 'state',
				oldValue: 'unstarted',
				newValue: 'started',
			},
			{
				...event,
				id: `${project.id}-e-d`,
				actorUserId: 'someone-else',
				actorLabel: 'pip@example.com',
				field: 'label',
				newValue: 'ux',
			},
			{
				...event,
				id: `${project.id}-e-e`,
				actorKeyId: 'gone-key',
				actorLabel: 'old-agent',
				field: 'title',
				oldValue: 'Bug',
				newValue: 'Started by an agent',
			},
		],
	})
	return project.id
}

/** What must survive a round trip: everything but ids, exportedAt and the "imported" rows the import adds. */
function comparable(file: ProjectExport) {
	return {
		project: { ...file.project, id: undefined, isPublic: undefined },
		labels: file.labels.map(l => ({ name: l.name, color: l.color })),
		stories: file.stories.map(s => ({
			...s,
			id: undefined,
			comments: s.comments.map(c => ({ ...c, id: undefined })),
			history: s.history.filter(h => h.field !== 'imported'),
		})),
	}
}

describe('full project export', () => {
	it('round trips: export, import, export gives the same project, with the old ids in history', async () => {
		const sourceId = await seedProject(owner.id)
		const first = await exportProject(sourceId)
		expect(first.file).toMatchObject({ format: 'opentracker-export', version: 1, exportedAt: NOW.toISOString() })
		expect(first.file.stories.map(s => s.number)).toEqual([1, 3, 7, 12])
		const started = first.file.stories[1]
		expect(started).toMatchObject({ startedBy: 'claude-laptop', labels: ['api', 'ux'], requester: null })
		expect(started.comments.map(c => c.body)).toEqual(['First, same millisecond', 'Second, same millisecond', 'Later'])
		expect(started.history.map(h => [h.actorType, h.actor])).toEqual([
			['import', 'import'],
			['person', owner.email],
			['agent', 'claude-laptop'],
			['person', 'pip@example.com'],
			['agent', 'old-agent'],
		])
		// One story per line, so the file greps and diffs
		expect(first.text.trimEnd().split('\n')).toHaveLength(first.file.stories.length + 2)

		const copyId = await importFile(first.file, owner)
		const second = await exportProject(copyId)
		expect(comparable(second.file)).toEqual(comparable(first.file))
		expect(second.file.project.id).toBe(copyId)

		for (const [i, story] of second.file.stories.entries()) {
			expect(story.id).not.toBe(first.file.stories[i].id)
			expect(story.history.filter(h => h.field === 'imported')).toEqual([
				{
					at: NOW.toISOString(),
					actor: owner.email,
					actorType: 'person',
					field: 'imported',
					from: first.file.stories[i].id,
					to: null,
				},
			])
		}
		const copy = await prisma.project.findUniqueOrThrow({ where: { id: copyId } })
		expect(copy).toMatchObject({ userId: owner.id, isPublic: false, nextStoryNumber: 40 })
	}, 30_000)

	it('keeps actors it cannot match as named people and agents when someone else imports', async () => {
		const { file } = await exportProject(await seedProject(owner.id))
		const copyId = await importFile(file, stranger, { name: 'Their copy' })
		const { file: copy } = await exportProject(copyId)
		expect(copy.project.name).toBe('Their copy')
		expect(comparable(copy).stories[1].history).toEqual(comparable(file).stories[1].history)
		// The owner's key isn't the stranger's, so the agent keeps its name but starts nothing here
		expect(copy.stories[1].startedBy).toBeNull()
		const unmatched = await prisma.storyEvent.count({ where: { projectId: copyId, actorUserId: UNMATCHED_ACTOR_ID } })
		expect(unmatched).toBe(2)
	}, 30_000)

	it('stops a chunk for a project the caller did not start', async () => {
		const { file } = await exportProject(await seedProject(owner.id))
		const start = { type: 'startExport' as const, name: 'Mine', project: { ...file.project }, labels: [] }
		const { projectId, importToken } = await startExportImport(prisma, owner.id, start, SECRET, NOW)
		await expect(
			importExportStories(prisma, stranger, projectId, file.stories, { secret: SECRET, token: importToken }, NOW),
		).rejects.toBeInstanceOf(ImportNotFoundError)
		expect(await prisma.story.count({ where: { projectId } })).toBe(0)
	})

	it('exports and imports a few thousand stories with history in bounded queries and chunks', async () => {
		const count = 3000
		const project = await prisma.project.create({ data: { name: 'Big', userId: owner.id, nextStoryNumber: count + 1 } })
		const label = await prisma.label.create({ data: { projectId: project.id, name: 'bulk' } })
		const at = new Date('2025-05-01T00:00:00Z')
		const stories = Array.from({ length: count }, (_, i) => ({
			id: `s-${i}`,
			projectId: project.id,
			number: i + 1,
			title: `Story ${i + 1}`,
			description: 'x'.repeat(200),
			type: 'feature',
			state: i % 3 === 0 ? 'accepted' : 'unstarted',
			position: i,
			createdAt: at,
		}))
		for (let i = 0; i < count; i += 500) await prisma.story.createMany({ data: stories.slice(i, i + 500) })
		const children = stories.map(s => s.id)
		for (let i = 0; i < count; i += 500) {
			const ids = children.slice(i, i + 500)
			await prisma.comment.createMany({ data: ids.map(storyId => ({ storyId, content: 'Looks good', createdAt: at })) })
			await prisma.storyLabel.createMany({ data: ids.map(storyId => ({ storyId, labelId: label.id })) })
			await prisma.storyEvent.createMany({
				data: ids.flatMap(storyId =>
					['created', 'state', 'points'].map(field => ({
						storyId,
						projectId: project.id,
						actorUserId: owner.id,
						actorLabel: owner.email,
						field,
						newValue: '1',
						createdAt: at,
					})),
				),
			})
		}

		const counter = countingClient()
		try {
			const { file } = await exportProject(project.id, counter.client)
			const exportQueries = counter.count()
			expect(file.stories).toHaveLength(count)
			expect(file.stories.every(s => s.comments.length === 1 && s.history.length === 3 && s.labels[0] === 'bulk')).toBe(true)
			// The project and labels once, stories, story labels, comments and history per page, then one empty page
			const pages = Math.ceil(count / EXPORT_PAGE)
			expect(exportQueries).toBeGreaterThan(pages * 4)
			expect(exportQueries).toBeLessThanOrEqual(3 + pages * 4)

			const chunks = chunkExportStories(file.stories)
			for (const chunk of chunks) expect(exportInsertCount(chunk)).toBeLessThanOrEqual(MAX_INSERTS_PER_REQUEST)
			// Each chunk is its own Worker request; the busiest must stay well inside the 1,000 query cap
			let busiest = 0
			counter.reset()
			const copyId = await importFile(file, owner, {
				client: counter.client,
				afterChunk: () => {
					busiest = Math.max(busiest, counter.count())
					counter.reset()
				},
			})
			expect(chunks.length).toBeGreaterThan(1)
			expect(busiest).toBeGreaterThan(0)
			expect(busiest).toBeLessThanOrEqual(MAX_INSERTS_PER_REQUEST + 10)
			expect(await prisma.story.count({ where: { projectId: copyId } })).toBe(count)
			expect(await prisma.storyEvent.count({ where: { projectId: copyId } })).toBe(count * 4)
		} finally {
			await counter.client.$disconnect()
		}
	}, 120_000)
})

const story: ExportStory = {
	id: 's1',
	number: 1,
	type: 'feature',
	title: 'One',
	description: '',
	state: 'unscheduled',
	points: null,
	priority: false,
	iteration: null,
	position: 0,
	labels: [],
	deadline: null,
	blockedReason: null,
	proofUrl: null,
	requester: null,
	startedBy: null,
	createdAt: NOW.toISOString(),
	updatedAt: NOW.toISOString(),
	acceptedAt: null,
	startedAt: null,
	comments: [],
	history: [],
}
const file = {
	format: 'opentracker-export',
	version: 1,
	exportedAt: NOW.toISOString(),
	project: {
		id: 'p1',
		name: 'P',
		velocity: 10,
		velocityOverride: null,
		iterationLength: 7,
		nextStoryNumber: 2,
		isPublic: false,
		createdAt: NOW.toISOString(),
	},
	labels: [],
	stories: [story],
}

describe('readProjectExport', () => {
	it('reads a valid file and explains the rest', () => {
		expect(readProjectExport(file).stories).toHaveLength(1)
		expect(() => readProjectExport({ ...file, format: 'pivotal' })).toThrow("isn't an opentracker export")
		expect(() => readProjectExport({ ...file, version: 2 })).toThrow('newer version')
		expect(() => readProjectExport({ ...file, stories: [story, story] })).toThrow('Story number 1 appears twice')
		expect(() => readProjectExport({ ...file, stories: [{ ...story, state: 'doing' }] })).toThrow('stories.0.state')
	})
})

describe('the busiest story', () => {
	it('imports alone in one request when its history is over the usual chunk budget', async () => {
		const at = NOW.toISOString()
		const busy: ExportStory = {
			...story,
			comments: Array.from({ length: 2000 }, (_, i) => ({ id: `c${i}`, author: null, body: `Comment ${i}`, createdAt: at })),
			history: Array.from({ length: 6000 }, (_, i) => ({
				at,
				actor: owner.email,
				actorType: 'person' as const,
				field: 'title' as const,
				from: `Title ${i}`,
				to: `Title ${i + 1}`,
			})),
		}
		const second = { ...story, id: 's2', number: 2 }
		const big = readProjectExport({ ...file, stories: [second, busy] })
		const chunks = chunkExportStories(big.stories)
		expect(chunks.map(c => c.map(s => s.number))).toEqual([[2], [1]])

		const counter = countingClient()
		try {
			let busiest = 0
			const copyId = await importFile(big, owner, {
				client: counter.client,
				afterChunk: () => {
					busiest = Math.max(busiest, counter.count())
					counter.reset()
				},
			})
			expect(busiest).toBeLessThan(1000)
			const copied = await prisma.story.findFirstOrThrow({ where: { projectId: copyId, number: 1 }, select: { id: true } })
			expect(await prisma.comment.count({ where: { storyId: copied.id } })).toBe(2000)
			expect(await prisma.storyEvent.count({ where: { storyId: copied.id } })).toBe(6001)
		} finally {
			await counter.client.$disconnect()
		}
	}, 60_000)
})

describe('JSON export route', () => {
	it('lets only the owner download it', async () => {
		const projectId = await seedProject(owner.id)
		const [ownerCookie, strangerCookie] = await Promise.all([sessionCookie(context, owner), sessionCookie(context, stranger)])
		const get = async (cookie: string | null) => {
			const request = new Request(`http://localhost/tracker/${projectId}/export.json`, {
				headers: cookie ? { Cookie: cookie } : {},
			})
			try {
				return await exportLoader({ request, params: { projectId }, context })
			} catch (thrown) {
				if (thrown instanceof Response) return thrown
				throw thrown
			}
		}
		const response = await get(ownerCookie)
		expect(response.status).toBe(200)
		expect(response.headers.get('Content-Type')).toBe('application/json; charset=utf-8')
		expect(response.headers.get('Content-Disposition')).toMatch(/^attachment; filename="Round_trip_\d{8}_\d{4}\.json"$/)
		const raw: unknown = await response.json()
		expect(readProjectExport(raw).stories).toHaveLength(4)
		expect((await get(strangerCookie)).status).toBe(404)
		expect((await get(null)).status).toBe(302)

		// A public board is still the owner's to export
		await prisma.project.update({ where: { id: projectId }, data: { isPublic: true } })
		expect((await get(strangerCookie)).status).toBe(404)
	})
})
