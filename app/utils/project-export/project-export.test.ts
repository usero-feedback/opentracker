import type { PrismaClient } from '@prisma/client'
import type { AppLoadContext } from 'react-router'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { loader as boardLoader } from '~/routes/tracker.$projectId'
import { loader as exportLoader } from '~/routes/tracker.$projectId_.export[.]json'
import { sessionCookie, testContext } from '~/test/context'
import { countingClient, createTestDb } from '~/test/d1'
import { chunkExportStories, exportInsertCount, MAX_INSERTS_PER_REQUEST } from '../pivotal-import/chunks'
import { fixedCalendar, replanCalendar } from '../iterations'
import { ownerMembership } from '../members.server'
import { emailName } from '../person-name'
import { serializeSchedule } from '../project-settings'
import { createTrackerDb } from '../tracker-db.server'
import { importBlockers, ImportNotFoundError } from '../pivotal-import/import.server'
import { EXPORT_PAGE, EXPORT_PROJECT_SELECT, projectExportPieces } from './export.server'
import { ExportFileError, type ExportStory, nextNumberAfter, type ProjectExport, readProjectExport } from './format'
import { ExportImportRequestSchema, importExportStories, startExportImport, UNMATCHED_ACTOR_ID } from './import.server'

const SECRET = 'test-secret'
const NOW = new Date('2026-12-18T09:00:00Z')
const SCHEDULE = [
	{ from: 1, start: '2025-01-06T00:00:00.000Z', length: 14 },
	{ from: 4, start: '2025-02-17T00:00:00.000Z', length: 16 },
	{ from: 5, start: '2025-03-05T00:00:00.000Z', length: 7 },
]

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
		epics: file.epics,
	})
	if (start.type !== 'startExport') throw new Error('expected a start request')
	const { projectId, importToken } = await startExportImport(client, user.id, start, SECRET, NOW)
	for (const stories of chunkExportStories(file.stories)) {
		const chunk = ExportImportRequestSchema.parse({ type: 'exportStories', projectId, importToken, stories })
		if (chunk.type !== 'exportStories') throw new Error('expected a chunk')
		await importExportStories(client, user, projectId, chunk.stories, { secret: SECRET, token: importToken }, NOW)
		options.afterChunk?.()
	}
	const blockers = file.stories.flatMap(s => s.blockedBy.map(blockedBy => ({ story: s.number, blockedBy })))
	if (blockers.length > 0) await importBlockers(client, user.id, projectId, blockers, { secret: SECRET, token: importToken }, NOW)
	return projectId
}

/** A board with every kind of story, comment and history row the export has to carry. */
async function seedProject(userId: string): Promise<string> {
	const project = await prisma.project.create({
		data: {
			name: 'Round trip',
			userId,
			members: ownerMembership(userId),
			velocity: 7,
			velocityOverride: 9,
			velocityWindow: 2,
			// Fortnights from a Monday, then weeks from a Wednesday
			iterationLength: 7,
			iterationSchedule: JSON.stringify(SCHEDULE),
			pointScale: 'fibonacci',
			estimateBugsAndChores: true,
			nextStoryNumber: 40,
			createdAt: new Date('2025-01-06T00:00:00Z'),
		},
	})
	await prisma.gitHubRepo.createMany({
		data: [
			{ projectId: project.id, url: 'https://github.com/o/r', isPrivate: true },
			{ projectId: project.id, url: 'https://github.com/o/a', isPrivate: true },
			{ projectId: project.id, url: 'https://github.com/o/open', isPrivate: false },
		],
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
	// Priority order is neither alphabetical nor oldest first
	await prisma.epic.createMany({
		data: [
			{ projectId: project.id, labelId: api.id, position: 3.5, createdAt: new Date('2025-01-07T00:00:00Z') },
			{
				projectId: project.id,
				labelId: ux.id,
				position: -2,
				description: 'Make it **nice**',
				createdAt: new Date('2025-01-08T00:00:00Z'),
			},
		],
	})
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
				requestedById: userId,
				owners: { create: [{ userId }] },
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
		prisma.story.create({
			data: { ...base, number: 13, title: 'Not doing', type: 'feature', state: 'closed', points: 3, iteration: 4, position: 5 },
		}),
	])
	const [, started] = stories
	// The first waits for a story further down the file, the second for one that no longer blocks
	await prisma.storyBlocker.createMany({
		data: [
			{ storyId: stories[0].id, blockerId: stories[3].id, projectId: project.id },
			{ storyId: started.id, blockerId: stories[2].id, projectId: project.id },
			{ storyId: started.id, blockerId: stories[0].id, projectId: project.id },
		],
	})
	const same = new Date('2025-02-03T00:00:00.000Z')
	await prisma.comment.createMany({
		data: [
			{ id: `${project.id}-c-b`, storyId: started.id, content: 'Second, same millisecond', createdAt: same },
			{ id: `${project.id}-c-a`, storyId: started.id, content: 'First, same millisecond', authorId: userId, createdAt: same },
			{
				id: `${project.id}-c-c`,
				storyId: started.id,
				content: 'Later',
				githubLogin: 'octocat',
				createdAt: new Date('2025-02-04T00:00:00Z'),
			},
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
			{ ...event, id: `${project.id}-e-f`, actorLabel: 'github:octocat', field: 'state', newValue: 'finished' },
		],
	})
	return project.id
}

/** What must survive a round trip: everything but ids, exportedAt and the "imported" rows the import adds. */
function comparable(file: ProjectExport) {
	return {
		project: { ...file.project, id: undefined, isPublic: undefined },
		labels: file.labels.map(l => ({ name: l.name, color: l.color })),
		epics: file.epics.map(e => ({ ...e, id: undefined })),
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
		expect(first.file.stories.map(s => s.number)).toEqual([1, 3, 7, 12, 13])
		expect(first.file.stories.map(s => s.blockedBy)).toEqual([[12], [1, 7], [], [], []])
		expect(first.file.stories[4]).toMatchObject({ state: 'closed', iteration: 4, position: 5 })
		const started = first.file.stories[1]
		expect(started).toMatchObject({
			startedBy: 'claude-laptop',
			labels: ['api', 'ux'],
			requester: owner.email,
			owners: [owner.email],
		})
		expect(started.comments.map(c => c.author)).toEqual([owner.email, null, null])
		expect(first.file.project).toMatchObject({
			iterationLength: 7,
			iterationSchedule: SCHEDULE,
			startWeekday: 3,
			pointScale: 'fibonacci',
			estimateBugsAndChores: true,
			velocityWindow: 2,
			privateRepos: ['https://github.com/o/a', 'https://github.com/o/r'],
		})
		expect(started.comments.map(c => c.body)).toEqual(['First, same millisecond', 'Second, same millisecond', 'Later'])
		expect(started.history.map(h => [h.actorType, h.actor])).toEqual([
			['import', 'import'],
			['person', owner.email],
			['agent', 'claude-laptop'],
			['person', 'pip@example.com'],
			['agent', 'old-agent'],
			['github', 'octocat'],
		])
		expect(started.comments.map(c => c.githubLogin)).toEqual([null, null, 'octocat'])
		expect(first.file.epics.map(e => [e.label, e.description, e.createdAt])).toEqual([
			['ux', 'Make it **nice**', '2025-01-08T00:00:00.000Z'],
			['api', null, '2025-01-07T00:00:00.000Z'],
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

	it('still hides links into private repositories from visitors once the copy is public', async () => {
		const { file } = await exportProject(await seedProject(owner.id))
		// Edited by hand, and more than one insert holds
		const privateRepos = ['https://GitHub.com/O/R', ...Array.from({ length: 101 }, (_, i) => `https://github.com/o/r${i}`)]
		const copyId = await importFile({ ...file, project: { ...file.project, privateRepos } }, owner)
		await prisma.project.update({ where: { id: copyId }, data: { isPublic: true } })
		const proofFor = async (cookie: string | null) => {
			const request = new Request(`http://localhost/tracker/${copyId}`, { headers: cookie ? { Cookie: cookie } : {} })
			const board = await boardLoader({ request, params: { projectId: copyId }, context })
			if (board instanceof Response) throw new Error('no board')
			return board.data.currentStories.find(s => s.number === 3)?.proofUrl
		}
		expect(await proofFor(null)).toBeNull()
		expect(await proofFor(await sessionCookie(context, owner))).toBe('https://github.com/o/r/pull/1')
		expect(await prisma.gitHubRepo.count({ where: { projectId: copyId, isPrivate: true } })).toBe(102)
	})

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
		expect(copy.stories[1]).toMatchObject({ requester: null, owners: [] })
		expect(copy.stories[1].comments.map(c => c.author)).toEqual([null, null, null])
		expect(copy.stories[1].history.at(-1)).toMatchObject({
			field: 'imported',
			to: `Not on this project: requester ${owner.email}; owner ${owner.email}; comment 1 by ${owner.email}`,
		})
	}, 30_000)

	it("never says a teammate's agent is the importer's: a card started before the import shows the agent alone", async () => {
		const pip = await prisma.user.create({ data: { email: 'pip.import@example.com', password: 'x' } })
		const pipsKey = await prisma.apiKey.create({
			data: { userId: pip.id, name: 'claude-laptop', keyHash: 'h-pip-import', prefix: 'lt_' },
		})
		const sourceId = await seedProject(owner.id)
		await prisma.projectMember.create({ data: { projectId: sourceId, userId: pip.id, role: 'member' } })
		// The importer owns the story, but Pip's agent, whose key has the same name, started it
		await prisma.story.updateMany({ where: { projectId: sourceId, number: 3 }, data: { startedByKeyId: pipsKey.id } })
		const onCard = async (projectId: string) => {
			const card = (await createTrackerDb(prisma, projectId).getBoardStories()).current.find(s => s.number === 3)
			return [card?.startedByPerson, card?.startedBy]
		}
		expect(await onCard(sourceId)).toEqual(['pip.import', 'claude-laptop'])

		const { file } = await exportProject(sourceId)
		const copyId = await importFile(file, owner)
		expect(await onCard(copyId)).toEqual([null, 'claude-laptop'])
		// Nor when the file claims a start still to come
		const later = file.stories.map(s => (s.number === 3 ? { ...s, startedAt: '2030-01-01T00:00:00.000Z' } : s))
		expect(await onCard(await importFile({ ...file, stories: later }, owner))).toEqual([null, 'claude-laptop'])

		// Started again here, the key is certain
		const ownKey = await prisma.apiKey.findFirstOrThrow({ where: { userId: owner.id, name: 'claude-laptop' } })
		await prisma.story.updateMany({
			where: { projectId: copyId, number: 3 },
			data: { startedAt: new Date(NOW.getTime() + 1000), startedByKeyId: ownKey.id },
		})
		expect(await onCard(copyId)).toEqual([emailName(owner.email), 'claude-laptop'])

		// History: the agent's changes from the file name nobody, the one made here names its owner
		const { id: storyId } = await prisma.story.findFirstOrThrow({ where: { projectId: copyId, number: 3 } })
		const row = { storyId, projectId: copyId, field: 'priority', oldValue: 'false', newValue: 'true' }
		const byAgent = { ...row, actorUserId: owner.id, actorKeyId: ownKey.id, actorLabel: 'claude-laptop' }
		await prisma.storyEvent.createMany({
			data: [
				{ ...byAgent, id: 'from-file', createdAt: new Date(NOW.getTime() - 60_000) },
				{ ...byAgent, id: 'made-here', createdAt: new Date(NOW.getTime() + 60_000) },
			],
		})
		const events = await createTrackerDb(prisma, copyId).getStoryHistory(storyId, 50)
		expect(events.find(e => e.id === 'from-file')?.person).toBeNull()
		expect(events.find(e => e.id === 'made-here')?.person?.name).toBe(emailName(owner.email))
	}, 30_000)

	it('names only people on the project, and an import keeps the ones it can match', async () => {
		const teammate = await prisma.user.create({ data: { email: 'Sam@example.com', password: 'x' } })
		const gone = await prisma.user.create({ data: { email: 'gone@example.com', password: 'x' } })
		const projectId = await seedProject(owner.id)
		await prisma.projectMember.create({ data: { projectId, userId: teammate.id, role: 'member' } })
		const story = await prisma.story.findFirstOrThrow({ where: { projectId, number: 3 }, select: { id: true } })
		await prisma.story.update({ where: { id: story.id }, data: { requestedById: teammate.id, updatedAt: NOW } })
		await prisma.storyOwner.createMany({
			data: [
				{ storyId: story.id, userId: teammate.id, createdAt: new Date(Date.now() + 1000) },
				{ storyId: story.id, userId: gone.id, createdAt: new Date(Date.now() + 2000) },
			],
		})
		await prisma.comment.createMany({
			data: [
				{ storyId: story.id, content: 'From Sam', authorId: teammate.id, createdAt: new Date('2025-02-05T00:00:00Z') },
				{ storyId: story.id, content: 'From someone gone', authorId: gone.id, createdAt: new Date('2025-02-06T00:00:00Z') },
				{ storyId: story.id, content: 'Sam again', authorId: teammate.id, createdAt: new Date('2025-02-07T00:00:00Z') },
			],
		})

		const { text, file } = await exportProject(projectId)
		expect(text).not.toContain('gone@example.com')
		expect(file.stories[1]).toMatchObject({ requester: 'Sam@example.com', owners: [owner.email, 'Sam@example.com'] })
		expect(file.stories[1].comments.map(c => c.author)).toEqual([
			owner.email,
			null,
			null,
			'Sam@example.com',
			null,
			'Sam@example.com',
		])

		const { file: copy } = await exportProject(await importFile(file, owner))
		expect(copy.stories[1]).toMatchObject({ requester: null, owners: [owner.email] })
		expect(copy.stories[1].comments.map(c => c.author)).toEqual([owner.email, null, null, null, null, null])
		expect(copy.stories[1].history.at(-1)?.to).toBe(
			'Not on this project: requester Sam@example.com; owner Sam@example.com; comments 4, 6 by Sam@example.com',
		)
		expect(copy.stories[0].history.at(-1)?.to).toBeNull()
	}, 30_000)

	it('stops a chunk for a project the caller did not start', async () => {
		const { file } = await exportProject(await seedProject(owner.id))
		const start = { type: 'startExport' as const, name: 'Mine', project: { ...file.project }, labels: [], epics: [] }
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

		const counter = countingClient(db.db)
		try {
			const { file } = await exportProject(project.id, counter.client)
			const exportQueries = counter.count()
			expect(file.stories).toHaveLength(count)
			expect(file.stories.every(s => s.comments.length === 1 && s.history.length === 3 && s.labels[0] === 'bulk')).toBe(true)
			// The project, its private repositories, labels, members and blockers once, stories, story labels, owners, comments and history per page, then one empty page
			const pages = Math.ceil(count / EXPORT_PAGE)
			expect(exportQueries).toBeGreaterThan(pages * 5)
			expect(exportQueries).toBeLessThanOrEqual(7 + pages * 5)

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
			// Eleven of its own: starting the project, and reading its labels, keys and members
			expect(busiest).toBeLessThanOrEqual(MAX_INSERTS_PER_REQUEST + 11)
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
	pivotalId: null,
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
	blockedBy: [],
	proofUrl: null,
	requester: null,
	owners: [],
	startedBy: null,
	createdAt: NOW.toISOString(),
	updatedAt: NOW.toISOString(),
	acceptedAt: null,
	finishedAt: null,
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

	it('refuses a calendar that would mean millions of iterations, and keeps every schedule the app writes', () => {
		const withProject = (project: Record<string, unknown>) => ({ ...file, project: { ...file.project, ...project } })
		const refused = [
			{ iterationSchedule: [...SCHEDULE].reverse() },
			{ iterationSchedule: SCHEDULE.slice(1) },
			{
				iterationSchedule: [
					{ from: 1, start: '2026-01-01T00:00:00.000Z', length: 1 },
					{ from: 1_000_000, start: '2026-01-02T00:00:00.000Z', length: 7 },
				],
			},
			{ iterationSchedule: [{ from: 1, start: '0001-01-01T00:00:00.000Z', length: 1 }] },
			{ createdAt: '0001-01-01T00:00:00.000Z', iterationLength: 1 },
		]
		for (const project of refused)
			expect(() => readProjectExport(withProject(project)), JSON.stringify(project)).toThrow(ExportFileError)

		// Changed in iteration 1, so iteration 0 keeps the first length for imported accepts
		const weekly = fixedCalendar(new Date('2026-12-14T00:00:00Z'), 7)
		const early = serializeSchedule(replanCalendar(weekly, NOW, 14, 3))
		const iterationSchedule: unknown = JSON.parse(early ?? '')
		expect(readProjectExport(withProject({ iterationSchedule })).project.iterationSchedule).toEqual(iterationSchedule)
		expect(readProjectExport(withProject({ iterationSchedule: SCHEDULE })).project.iterationSchedule).toEqual(SCHEDULE)
	})

	it('reads a file made before finishedAt was exported', () => {
		const { finishedAt: _, ...older } = story
		expect(readProjectExport({ ...file, stories: [older] }).stories[0].finishedAt).toBeNull()
	})

	it('carries when a story was finished, only while it waits, and never later than the import', async () => {
		const project = await prisma.project.create({
			data: { name: 'Waiting', userId: owner.id, members: ownerMembership(owner.id), nextStoryNumber: 4 },
		})
		const finishedAt = new Date('2026-12-10T00:00:00Z')
		const base = { projectId: project.id, title: 'S', type: 'feature' }
		await prisma.story.createMany({
			data: [
				{ ...base, number: 1, state: 'delivered', finishedAt },
				{ ...base, number: 2, state: 'accepted', finishedAt },
				{ ...base, number: 3, state: 'finished', finishedAt: new Date('2027-01-01T00:00:00Z') },
			],
		})
		const exported = await exportProject(project.id)
		expect(exported.file.stories.map(s => s.finishedAt)).toEqual([finishedAt.toISOString(), null, '2027-01-01T00:00:00.000Z'])
		const copy = await importFile(exported.file, owner)
		const rows = await prisma.story.findMany({ where: { projectId: copy }, orderBy: { number: 'asc' } })
		expect(rows.map(r => r.finishedAt)).toEqual([finishedAt, null, NOW])
	})

	it('reads a file made before owners and project settings were exported', () => {
		const { owners: _owners, ...old } = story
		const comments = [{ id: 'c1', author: null, body: 'Hi', createdAt: NOW.toISOString() }]
		const read = readProjectExport({ ...file, stories: [{ ...old, comments }] })
		expect(read.stories[0].owners).toEqual([])
		expect(read.stories[0].comments[0].githubLogin).toBeNull()
		expect(read.project.privateRepos).toEqual([])
		expect(read.epics).toEqual([])
		expect(read.project).toMatchObject({
			iterationSchedule: null,
			pointScale: 'powers',
			estimateBugsAndChores: false,
			velocityWindow: 3,
		})
	})
})

describe('a deadline that is no real date', () => {
	it('is left out on its own, and kept as text in the history of the story', async () => {
		const release = { ...story, type: 'release' as const, state: 'unstarted' as const, requester: 'gone@example.com' }
		const stories = [
			{ ...release, deadline: '2026-02-31' },
			{ ...release, id: 's2', number: 2, deadline: '2026-13-01', requester: null },
			{ ...release, id: 's3', number: 3, deadline: '2028-02-29', requester: null },
		]
		const copyId = await importFile(readProjectExport({ ...file, stories }), owner)
		const { file: copy } = await exportProject(copyId)
		expect(copy.stories.map(s => [s.title, s.deadline, s.history.at(-1)?.to])).toEqual([
			['One', null, 'Not on this project: requester gone@example.com. Deadline left out, not a real date: 2026-02-31'],
			['One', null, 'Deadline left out, not a real date: 2026-13-01'],
			['One', '2028-02-29', null],
		])
		expect(() => readProjectExport({ ...file, stories: [{ ...release, deadline: 'soon' }] })).toThrow('stories.0.deadline')
	})
})

describe('the busiest story', () => {
	it('imports alone in one request when its history is over the usual chunk budget', async () => {
		const at = NOW.toISOString()
		const busy: ExportStory = {
			...story,
			comments: Array.from({ length: 2000 }, (_, i) => ({
				id: `c${i}`,
				author: null,
				githubLogin: null,
				body: `Comment ${i}`,
				createdAt: at,
			})),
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

		const counter = countingClient(db.db)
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
	it('lets only owners and members download it', async () => {
		const projectId = await seedProject(owner.id)
		const [member, viewer] = await Promise.all([
			prisma.user.create({ data: { email: 'member@example.com', password: 'x' } }),
			prisma.user.create({ data: { email: 'viewer@example.com', password: 'x' } }),
		])
		await prisma.projectMember.createMany({
			data: [
				{ projectId, userId: member.id, role: 'member' },
				{ projectId, userId: viewer.id, role: 'viewer' },
			],
		})
		const [ownerCookie, strangerCookie, memberCookie, viewerCookie] = await Promise.all(
			[owner, stranger, member, viewer].map(user => sessionCookie(context, user)),
		)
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
		expect(readProjectExport(raw).stories).toHaveLength(5)
		expect((await get(memberCookie)).status).toBe(200)
		expect((await get(viewerCookie)).status).toBe(404)
		expect((await get(strangerCookie)).status).toBe(404)
		expect((await get(null)).status).toBe(302)

		// A public board is still only the team's to export: the file holds people's emails
		await prisma.project.update({ where: { id: projectId }, data: { isPublic: true } })
		expect((await get(strangerCookie)).status).toBe(404)
		expect((await get(viewerCookie)).status).toBe(404)
	})
})
