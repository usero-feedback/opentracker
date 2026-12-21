import type { PrismaClient } from '@prisma/client'
import type { AppLoadContext } from 'react-router'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { resetToolCallRateLimit } from '~/mcp/rateLimit'
import { getStory } from '~/mcp/tools/getStory'
import { listStories } from '~/mcp/tools/listStories'
import { moveStory } from '~/mcp/tools/moveStory'
import type { McpContext } from '~/mcp/types'
import { loader as restStories } from '~/routes/api.projects.$projectId.stories'
import { loader as pivotalLoader } from '~/routes/pivotal.$id'
import { loader as boardLoader } from '~/routes/tracker.$projectId'
import { action as importAction } from '~/routes/tracker.import'
import { loader as searchLoader } from '~/routes/tracker.$projectId_.search'
import { apiKeyStorageFields } from '~/utils/api-auth.server'
import { jsonToFormData } from '~/utils/deserialise'
import {
	FILL_BATCH,
	fillPivotalIds,
	findPivotalStory,
	MAX_NAMED,
	storiesNamed,
	storyIdsFor,
	storyIdsForEach,
} from '~/utils/pivotal-id.server'
import { importExportStories, startExportImport } from '~/utils/project-export/import.server'
import { EXPORT_PROJECT_SELECT, projectExportPieces } from '~/utils/project-export/export.server'
import { readProjectExport } from '~/utils/project-export/format'
import { sessionCookie, testContext } from './context'
import { countingClient, createTestDb } from './d1'
import { mcpContext, okOf, runTool } from './mcp'

// The AWS SDK doesn't load under vitest; email is unconfigured here anyway
vi.mock('@aws-sdk/client-ses', () => ({ SESClient: class {}, SendEmailCommand: class {} }))

const ID = '187000109'
const LONG_AGO = new Date('2024-03-01T00:00:00.000Z')
const NOTE = (id = ID) => `Body\n\n---\n\n[Pivotal #${id}](https://www.pivotaltracker.com/story/show/${id}).`

let prisma: PrismaClient
let test: Awaited<ReturnType<typeof createTestDb>>
let context: AppLoadContext
let agent: McpContext
let apiKey = ''
let me: { id: string; email: string }
let stranger: { id: string; email: string }
const waiting: Array<Promise<unknown>> = []

beforeAll(async () => {
	test = await createTestDb()
	prisma = test.prisma
	context = testContext(test.db)
	context.cloudflare.ctx.waitUntil = promise => void waiting.push(promise)
	me = await prisma.user.create({ data: { email: 'me@example.com', password: 'x' } })
	stranger = await prisma.user.create({ data: { email: 'stranger@example.com', password: 'x' } })
	agent = await mcpContext(prisma, me)
	apiKey = `lt_${crypto.randomUUID()}`
	await prisma.apiKey.create({ data: { userId: me.id, name: 'rest', ...(await apiKeyStorageFields(apiKey)) } })
})

afterAll(async () => {
	await prisma.$disconnect()
	await test.dispose()
})

beforeEach(async () => {
	resetToolCallRateLimit()
	await prisma.project.deleteMany({})
})

interface Seed {
	number: number
	title?: string
	state?: string
	pivotalId?: string
	description?: string
}

/** old: imported before stories kept their Pivotal id. */
async function project(stories: Seed[], { old = false, isPublic = false, userId = me.id, role = 'owner' } = {}) {
	const created = await prisma.project.create({
		data: {
			name: 'P',
			userId,
			isPublic,
			updatedAt: LONG_AGO,
			pivotalIdsFrom: old ? 0 : null,
			members: { create: { userId, role } },
		},
	})
	for (let i = 0; i < stories.length; i += 200) {
		await prisma.story.createMany({
			data: stories.slice(i, i + 200).map(s => ({
				title: `Story ${s.number}`,
				type: 'feature',
				state: 'accepted',
				acceptedAt: s.state === undefined || s.state === 'accepted' ? LONG_AGO : null,
				...s,
				projectId: created.id,
				updatedAt: LONG_AGO,
			})),
		})
	}
	return created.id
}

const idsOf = async (projectId: string) =>
	Object.fromEntries((await prisma.story.findMany({ where: { projectId } })).map(s => [s.number, s.pivotalId]))

async function request(path: string, user: typeof me | null): Promise<Request> {
	const headers = user ? { Cookie: await sessionCookie(context, user) } : undefined
	return new Request(`http://localhost${path}`, { headers })
}

const thrownBy = async (run: Promise<unknown>): Promise<Response> => {
	const thrown: unknown = await run.then(
		() => undefined,
		(error: unknown) => error,
	)
	if (!(thrown instanceof Response)) throw new Error(`expected a Response, got ${String(thrown)}`)
	return thrown
}

describe('/pivotal/<id>', () => {
	const open = async (id: string, user: typeof me | null = me) =>
		thrownBy(pivotalLoader({ request: await request(`/pivotal/${id}`, user), params: { id }, context }))

	it('takes a member to the story, accepted or not, whatever their role', async () => {
		const projectId = await project([{ number: 7, pivotalId: ID }], { role: 'viewer' })
		const answer = await open(ID)
		expect(answer.status).toBe(302)
		expect(answer.headers.get('Location')).toBe(`/tracker/${projectId}?story=7`)
	})

	it('finds a story imported before ids were kept, before the backfill has run', async () => {
		// A mention, and an id this one only starts like
		const others = [
			{ number: 1, description: `Like Pivotal #${ID}` },
			{ number: 2, description: NOTE(`${ID}0`) },
		]
		const projectId = await project([...others, { number: 3, description: NOTE() }], { old: true })
		expect((await open(ID)).headers.get('Location')).toBe(`/tracker/${projectId}?story=3`)
	})

	it("says the same about someone else's story, public or not, as about none at all", async () => {
		await project([{ number: 1, pivotalId: ID }], { userId: stranger.id })
		await project([{ number: 1, pivotalId: ID }], { userId: stranger.id, isPublic: true })
		await project([{ number: 1, description: NOTE() }], { userId: stranger.id, old: true })
		const answers = await Promise.all([open(ID), open('999999999'), open('abc'), open('9'.repeat(21))])
		const seen = await Promise.all(answers.map(async a => [a.status, await a.text(), [...a.headers]]))
		expect(seen[0][0]).toBe(404)
		for (const answer of seen) expect(answer).toEqual(seen[0])
		expect((await open(ID, stranger)).status).toBe(302)
	})

	it('sends someone signed out to log in and come back, whether the id exists or not', async () => {
		await project([{ number: 1, pivotalId: ID }])
		for (const id of [ID, '999999999']) {
			const answer = await open(id, null)
			expect(answer.status).toBe(302)
			expect(answer.headers.get('Location')).toBe(`/login?redirectTo=${encodeURIComponent(`/pivotal/${id}`)}`)
		}
	})

	it('picks the project someone worked in last when several have the id', async () => {
		const real = await project([{ number: 7, pivotalId: ID }])
		const trial = await project([{ number: 9, pivotalId: ID }])
		const worked = async (projectId: string, at: string) => {
			const story = await prisma.story.findFirstOrThrow({ where: { projectId } })
			const event = { storyId: story.id, projectId, actorLabel: 'import', field: 'created', createdAt: new Date(at) }
			await prisma.storyEvent.create({ data: event })
		}
		await worked(real, '2026-01-01T00:00:00Z')
		await worked(trial, '2026-02-01T00:00:00Z')
		expect((await open(ID)).headers.get('Location')).toBe(`/tracker/${trial}?story=9`)
		await worked(real, '2026-03-01T00:00:00Z')
		expect((await open(ID)).headers.get('Location')).toBe(`/tracker/${real}?story=7`)
	})
})

describe('a lookup', () => {
	it('uses the index on the id, not a walk through every story', async () => {
		const projectId = await project([{ number: 7, pivotalId: ID }])
		await project([{ number: 7, pivotalId: ID }])
		const { client, sent, reset } = countingClient(test.db)
		try {
			const many = Array.from({ length: MAX_NAMED }, (_, i) => Number(ID) + i)
			const looks = [
				() => findPivotalStory(client, me.id, ID),
				() => storyIdsFor(client, projectId, ID),
				() => storyIdsForEach(client, projectId, [ID, '7', '8']),
				() => storiesNamed(client, projectId, many),
			]
			for (const look of looks) {
				reset()
				await look()
				const byId = sent().filter(sql => /WHERE.*`pivotalId` (?:=|IN) /s.test(sql))
				expect(byId).toHaveLength(1)
				const binds = Array<string>((byId[0].match(/\?/g) ?? []).length).fill('1')
				const plan = await test.db
					.prepare(`EXPLAIN QUERY PLAN ${byId[0]}`)
					.bind(...binds)
					.all()
				expect(JSON.stringify(plan.results)).toContain('Story_projectId_pivotalId_idx (projectId=? AND pivotalId=?)')
			}
		} finally {
			await client.$disconnect()
		}
	})
})

describe('a lookup while old ids are being filled in', () => {
	const lookups: Record<string, (client: PrismaClient, projectId: string) => Promise<number | undefined>> = {
		'a commit': async (client, projectId) => (await storiesNamed(client, projectId, [Number(ID)])).get(Number(ID))?.number,
		'the board search': async (client, projectId) => {
			const [id, ...more] = await storyIdsFor(client, projectId, ID)
			expect(more).toEqual([])
			return (await prisma.story.findUnique({ where: { id: id ?? '' } }))?.number
		},
		'/pivotal/<id>': async client => (await findPivotalStory(client, me.id, ID))?.number,
	}

	it.each(Object.keys(lookups))('finds the story for %s, whichever of its reads the filling comes before', async name => {
		let query = 0
		for (let fillBefore = 1; ; fillBefore++) {
			await prisma.project.deleteMany({})
			const projectId = await project([{ number: 3, description: NOTE() }], { old: true })
			query = 0
			const { client } = countingClient(test.db, async () => {
				if (++query === fillBefore) await fillPivotalIds(prisma, projectId)
			})
			try {
				expect(await lookups[name](client, projectId), `filled before query ${fillBefore}`).toBe(3)
			} finally {
				await client.$disconnect()
			}
			if (query < fillBefore) break
			// Filled in to the end, so the next lookup reads no descriptions
			expect((await prisma.project.findUniqueOrThrow({ where: { id: projectId } })).pivotalIdsFrom).toBeNull()
		}
		expect(query).toBeGreaterThanOrEqual(3)
	})
})

describe('the stories a push names', () => {
	const numbersOf = async (projectId: string, ids: number[]) =>
		Object.fromEntries([...(await storiesNamed(prisma, projectId, ids))].map(([id, story]) => [id, story.number]))

	it('are the ones with that number here, then those with it as their Pivotal id', async () => {
		const projectId = await project([
			{ number: 1, pivotalId: ID },
			{ number: 2, pivotalId: '1' },
			{ number: 3, pivotalId: '55' },
			{ number: 4, pivotalId: '55' },
		])
		await project([{ number: 9, pivotalId: '99' }])
		// 1 is a number here and an old id there; two have 55, where /pivotal/55 opens the lower one too
		expect(await numbersOf(projectId, [Number(ID), 1, 55, 99, 12345])).toEqual({ [ID]: 1, 1: 1, 55: 3 })
		expect(await numbersOf(projectId, [])).toEqual({})
	})

	it('include those imported before ids were kept, filled in or not, in few reads', async () => {
		const seeds: Seed[] = Array.from({ length: MAX_NAMED }, (_, i) => {
			const id = String(Number(ID) + i)
			return i % 2 === 0 ? { number: i + 1, description: NOTE(id) } : { number: i + 1, pivotalId: id }
		})
		const plain = { number: 90, description: 'Body\n\n---\n\nPivotal #777.' }
		const mention = { number: 91, description: `Like [Pivotal #888](https://example.com) and Pivotal #999.` }
		const projectId = await project([...seeds, plain, mention], { old: true })
		const { client, count } = countingClient(test.db)
		try {
			const ids = seeds.map((_, i) => Number(ID) + i)
			const found = await storiesNamed(client, projectId, ids)
			expect(ids.map(id => found.get(id)?.number)).toEqual(seeds.map(s => s.number))
			expect(count()).toBeLessThanOrEqual(6)
		} finally {
			await client.$disconnect()
		}
		expect(await numbersOf(projectId, [777, 888, 999])).toEqual({ 777: 90 })
	})

	it('go by the id a story has, whatever its description says', async () => {
		const projectId = await project([{ number: 1, pivotalId: '5', description: NOTE() }], { old: true })
		expect(await numbersOf(projectId, [Number(ID), 5])).toEqual({ 5: 1 })
	})

	it('are not every unfilled story whose id starts with a short number', async () => {
		const seeds = Array.from({ length: 50 }, (_, i) => ({ number: 1000 + i, description: NOTE(`12${7000000 + i}`) }))
		const projectId = await project(seeds, { old: true })
		const read = vi.spyOn(prisma.story, 'findMany')
		try {
			expect(await numbersOf(projectId, [12])).toEqual({})
			const rows = await Promise.all(read.mock.results.map(async r => (await r.value).length))
			expect(rows).toEqual([0, 0, 0])
		} finally {
			read.mockRestore()
		}
	})
})

describe('the board search for an id', () => {
	const Found = z.object({ rows: z.array(z.object({ number: z.number(), state: z.string() })), acceptedToo: z.number() })
	const find = async (projectId: string, id: string, user: typeof me | null = me) => {
		const search = await request(`/tracker/${projectId}/search?q=${encodeURIComponent(id)}`, user)
		return Found.parse(await searchLoader({ request: search, params: { projectId }, context }))
	}

	it('finds the story with that number first, then the one from Pivotal, long accepted or not', async () => {
		const projectId = await project([
			{ number: 5, pivotalId: '12' },
			{ number: 12, state: 'unscheduled' },
			{ number: 13, pivotalId: ID },
		])
		expect((await find(projectId, '12')).rows.map(s => [s.number, s.state])).toEqual([
			[12, 'unscheduled'],
			[5, 'accepted'],
		])
		for (const query of [ID, `#${ID}`, `id:${ID}`]) expect((await find(projectId, query)).rows.map(s => s.number)).toEqual([13])
		// Part of an id is no id
		expect(await find(projectId, '18700010')).toEqual({ rows: [], acceptedToo: 0 })
	})

	it('finds one imported before ids were kept, before the backfill has run', async () => {
		const others = [
			{ number: 1, description: `Like Pivotal #${ID}` },
			{ number: 2, description: NOTE('99') },
		]
		const projectId = await project([...others, { number: 3, description: NOTE() }], { old: true })
		// The first only mentions it, so it stays a finished story that matches too
		expect(await find(projectId, ID)).toMatchObject({ rows: [{ number: 3 }], acceptedToo: 1 })
		expect((await find(projectId, `id:${ID},99`)).rows.map(s => s.number).sort()).toEqual([2, 3])
	})

	it('answers whoever can see the board, for that board only', async () => {
		const hidden = await project([{ number: 1, pivotalId: ID }])
		const open = await project([{ number: 2, pivotalId: ID }], { isPublic: true })
		expect((await find(open, ID, null)).rows.map(s => s.number)).toEqual([2])
		for (const who of [stranger, null]) expect((await thrownBy(find(hidden, ID, who))).status).toBe(404)
		expect((await thrownBy(find(open, ''))).status).toBe(400)
	})
})

describe('list_stories and REST with an id', () => {
	const Listed = z.object({
		stories: z.array(z.object({ number: z.number(), pivotalId: z.string().nullable() })),
		totalCount: z.number(),
		hasMore: z.boolean(),
		nextOffset: z.number().nullable(),
	})
	const list = async (projectId: string, args: Record<string, unknown>) =>
		Listed.parse(okOf(await runTool(listStories, { projectId, ...args }, agent)))
	const numbers = async (projectId: string, args: Record<string, unknown>) =>
		(await list(projectId, args)).stories.map(s => s.number)

	it('leads with the number, then the Pivotal id, accepted ones too, then text', async () => {
		const projectId = await project([
			{ number: 1, state: 'started', title: 'Follow up on #12' },
			{ number: 5, pivotalId: '12' },
			{ number: 12 },
			{ number: 13, pivotalId: ID },
			{ number: 14, title: 'Done with #12' },
		])
		expect(await numbers(projectId, { search: '#12' })).toEqual([12, 5, 1])
		expect(await numbers(projectId, { search: ID })).toEqual([13])
		expect(await numbers(projectId, { search: `#${ID}` })).toEqual([13])
		// Text alone still leaves accepted work out
		expect(await numbers(projectId, { search: 'Done with' })).toEqual([])
		expect((await list(projectId, { search: ID })).stories[0].pivotalId).toBe(ID)

		const rest = new Request(`http://localhost/api/x?search=%23${ID}`, { headers: { Authorization: `Bearer ${apiKey}` } })
		const answer = z.object({ data: Listed }).parse(await restStories({ request: rest, params: { projectId }, context }))
		expect(answer.data.stories).toEqual([{ number: 13, pivotalId: ID }])
	})

	it('keeps every other filter', async () => {
		const projectId = await project([{ number: 12, pivotalId: ID }])
		expect(await numbers(projectId, { search: ID, state: 'started' })).toEqual([])
		expect(await numbers(projectId, { search: ID, state: 'accepted' })).toEqual([12])
		expect(await numbers(projectId, { search: ID, type: 'bug' })).toEqual([])
		expect(await numbers(projectId, { search: ID, owner: 'me' })).toEqual([])
	})

	it('pages without a gap or a repeat', async () => {
		const mentions = [1, 2, 3, 4].map(number => ({ number, state: 'started', title: `Mentions #12, ${number}` }))
		const projectId = await project([
			...mentions,
			{ number: 5, pivotalId: '12' },
			{ number: 12, state: 'started', title: 'Is #12' },
		])
		const all = await numbers(projectId, { search: '#12' })
		expect(all).toEqual([12, 5, 1, 2, 3, 4])
		for (const limit of [1, 2, 3, 4]) {
			const paged: number[] = []
			for (let offset: number | null = 0; offset !== null; ) {
				const page = await list(projectId, { search: '#12', limit, offset })
				expect(page.totalCount).toBe(6)
				paged.push(...page.stories.map(s => s.number))
				offset = page.nextOffset
			}
			expect(paged, `limit ${limit}`).toEqual(all)
		}
	})

	it('survives a number too large for the column', async () => {
		const longest = '9'.repeat(20)
		const projectId = await project([{ number: 1, pivotalId: longest }])
		expect(await numbers(projectId, { search: longest })).toEqual([1])
	})

	it('get_story gives the id, and a move takes it along', async () => {
		const from = await project([{ number: 1, state: 'started', description: NOTE() }], { old: true })
		const to = await project([])
		const story = await prisma.story.findFirstOrThrow({ where: { projectId: from } })
		await runTool(moveStory, { projectId: from, storyId: story.id, toProjectId: to }, agent)
		expect(okOf(await runTool(getStory, { projectId: to, storyId: story.id }, agent)).pivotalId).toBe(ID)
	})
})

describe('stories imported before ids were kept', () => {
	const openBoard = async (projectId: string, user: typeof me | null) => {
		await boardLoader({ request: await request(`/tracker/${projectId}`, user), params: { projectId }, context })
		await Promise.all(waiting.splice(0))
	}

	it('get theirs once a member opens the board, and nothing else about them changes', async () => {
		const stories = [{ number: 1, description: NOTE() }, { number: 2, description: `Like Pivotal #${ID}` }, { number: 3 }]
		const projectId = await project(stories, { old: true, isPublic: true })
		const before = await prisma.story.findMany({ where: { projectId }, orderBy: { number: 'asc' } })
		const { updatedAt } = await prisma.project.findUniqueOrThrow({ where: { id: projectId } })

		await openBoard(projectId, null)
		expect(await idsOf(projectId)).toEqual({ 1: null, 2: null, 3: null })
		await openBoard(projectId, me)
		expect(await prisma.story.findMany({ where: { projectId }, orderBy: { number: 'asc' } })).toEqual([
			{ ...before[0], pivotalId: ID },
			before[1],
			before[2],
		])
		expect(await prisma.project.findUniqueOrThrow({ where: { id: projectId } })).toMatchObject({
			pivotalIdsFrom: null,
			updatedAt,
		})
		expect(await prisma.storyEvent.count({ where: { projectId } })).toBe(0)
	})

	it('leave the board every query it needs, and fit beside it in the 50 of a free plan', async () => {
		const open = Array.from({ length: 200 }, (_, i) => ({ number: i + 1, state: i % 2 ? 'unstarted' : 'unscheduled' }))
		const done = Array.from({ length: 200 }, (_, i) => ({ number: i + 201, description: NOTE(String(187000000 + i)) }))
		const projectId = await project([...open, ...done], { old: true })
		const { db, sent } = countingClient(test.db)
		const counted = testContext(db)
		counted.cloudflare.ctx.waitUntil = promise => void waiting.push(promise)
		await boardLoader({ request: await request(`/tracker/${projectId}`, me), params: { projectId }, context: counted })
		await Promise.all(waiting.splice(0))
		const queries = sent()
		expect(queries.length).toBeLessThanOrEqual(50)
		const firstFill = queries.findIndex(sql => sql.startsWith('UPDATE'))
		expect(firstFill).toBeGreaterThan(20)
		// The board has read everything by then
		expect(queries.slice(firstFill).every(sql => sql.startsWith('UPDATE'))).toBe(true)
		expect(Object.values(await idsOf(projectId)).filter(id => id !== null)).toHaveLength(FILL_BATCH)
	})

	const EDIT = new Date('2026-05-01T10:00:00.000Z')
	const cursor = async (projectId: string) =>
		(await prisma.project.findUniqueOrThrow({ where: { id: projectId } })).pivotalIdsFrom

	/** Runs one backfill with an edit landing just before each of these writes. */
	async function fillWhile(projectId: string, isWrite: (sql: string) => boolean, edit: () => Promise<unknown>) {
		const { client } = countingClient(test.db, async sql => {
			if (isWrite(sql)) await edit()
		})
		try {
			await fillPivotalIds(client, projectId)
		} finally {
			await client.$disconnect()
		}
	}
	const writes = (table: string) => (sql: string) => sql.startsWith('UPDATE') && sql.includes(`\`${table}\` SET`)

	it('keep an edit made during the backfill and never get an older time, however often they change', async () => {
		const projectId = await project(
			[
				{ number: 1, description: NOTE() },
				{ number: 2, description: NOTE('187000110') },
			],
			{ old: true },
		)
		const story = await prisma.story.findFirstOrThrow({ where: { projectId, number: 1 } })
		let edits = 0
		await fillWhile(projectId, writes('Story'), () =>
			prisma.story.update({ where: { id: story.id }, data: { title: `Edit ${++edits}`, updatedAt: EDIT } }),
		)
		expect(edits).toBeGreaterThan(1)
		const after = await prisma.story.findUniqueOrThrow({ where: { id: story.id } })
		expect(after).toMatchObject({ pivotalId: ID, title: `Edit ${edits}` })
		expect(after.updatedAt.getTime()).toBeGreaterThanOrEqual(EDIT.getTime())
		// The one nobody touched keeps its time
		const other = await prisma.story.findFirstOrThrow({ where: { projectId, number: 2 } })
		expect(other).toMatchObject({ pivotalId: '187000110', updatedAt: LONG_AGO })
		expect(await cursor(projectId)).toBeNull()
	})

	it("leave the project's time alone when its settings change during the backfill", async () => {
		const projectId = await project([{ number: 1, description: NOTE() }], { old: true })
		await fillWhile(projectId, writes('Project'), () =>
			prisma.project.update({ where: { id: projectId }, data: { name: 'Renamed', updatedAt: EDIT } }),
		)
		const after = await prisma.project.findUniqueOrThrow({ where: { id: projectId } })
		expect(after).toMatchObject({ name: 'Renamed', pivotalIdsFrom: null })
		expect(after.updatedAt.getTime()).toBeGreaterThanOrEqual(EDIT.getTime())
	})

	it('are taken up again by the next load when a write fails', async () => {
		const projectId = await project(
			[
				{ number: 1, description: NOTE() },
				{ number: 2, description: NOTE('187000110') },
			],
			{ old: true },
		)
		let failed = 0
		const fail = async () => {
			if (failed++ === 0) throw new Error('D1 is busy')
		}
		await expect(fillWhile(projectId, writes('Story'), fail)).rejects.toThrow()
		expect(await cursor(projectId)).toBe(0)
		await fillPivotalIds(prisma, projectId)
		expect(await idsOf(projectId)).toEqual({ 1: ID, 2: '187000110' })
		expect(await cursor(projectId)).toBeNull()
	})

	it.each(['2024-03-01T00:00:00.000Z', '2024-03-01 00:00:00'])('keep a time stored as %s', async stored => {
		const projectId = await project([{ number: 1, description: NOTE() }], { old: true })
		await test.db.prepare('UPDATE Story SET updatedAt = ? WHERE projectId = ?').bind(stored, projectId).run()
		await fillPivotalIds(prisma, projectId)
		expect(await prisma.story.findFirstOrThrow({ where: { projectId } })).toMatchObject({ pivotalId: ID, updatedAt: LONG_AGO })
	})

	it('are done in bounded batches that always move on, then never again', async () => {
		// The first batch names no id, so only the cursor can get past it
		const unclear = Array.from({ length: FILL_BATCH }, (_, i) => ({ number: i + 1, description: 'Like Pivotal #5' }))
		const imported = Array.from({ length: FILL_BATCH + 10 }, (_, i) => ({
			number: FILL_BATCH + i + 1,
			description: NOTE(String(187000000 + i)),
		}))
		const projectId = await project([...unclear, ...imported], { old: true })
		const counter = countingClient(test.db)
		try {
			const batches: number[] = []
			while ((await prisma.project.findUniqueOrThrow({ where: { id: projectId } })).pivotalIdsFrom !== null) {
				counter.reset()
				await fillPivotalIds(counter.client, projectId)
				batches.push(counter.count())
				expect(batches.length).toBeLessThanOrEqual(3)
			}
			// Two reads and the cursor, plus one write a story
			expect(batches).toEqual([3, FILL_BATCH + 3, 13])
			const ids = await idsOf(projectId)
			expect(imported.every((s, i) => ids[s.number] === String(187000000 + i))).toBe(true)
			expect(unclear.every(s => ids[s.number] === null)).toBe(true)

			counter.reset()
			await fillPivotalIds(counter.client, projectId)
			expect(counter.count()).toBe(1)
		} finally {
			await counter.client.$disconnect()
		}
	}, 60_000)
})

describe('an import page loaded before an update', () => {
	const post = async (body: Record<string, unknown>) => {
		const { headers } = await request('/', me)
		const sent = new Request('http://localhost/tracker/import', { method: 'POST', body: jsonToFormData(body), headers })
		const answer = await importAction({ request: sent, params: {}, context })
		return { status: answer.status, body: z.record(z.string(), z.unknown()).parse(await answer.json()) }
	}
	const start = { type: 'start', name: 'Old', projectStart: null, iterationLength: null, velocity: null, labels: [] }
	const story = { title: 'One', description: '', type: 'feature', state: 'unscheduled', points: null, priority: false }
	const row = { ...story, position: 0, deadline: null, createdAt: null, acceptedAt: null, labels: [], comments: [] }

	it('is told to reload, saves nothing more and can still take back what it started', async () => {
		const updated = {
			status: 400,
			body: { error: 'opentracker was updated while this page was open. Reload the page and import the file again.' },
		}
		expect(await post({ ...start, epics: [] })).toEqual(updated)
		expect(await prisma.project.count()).toBe(0)

		const { body } = await post({ ...start, nextStoryNumber: 2 })
		const step = { projectId: body.projectId, importToken: body.importToken }
		expect(await post({ ...step, type: 'stories', stories: [row] })).toEqual(updated)
		expect(await post({ ...step, type: 'links', numbers: [] })).toEqual(updated)
		expect(await prisma.story.count()).toBe(0)
		expect((await post({ ...step, type: 'abort' })).status).toBe(200)
		expect(await prisma.project.count()).toBe(0)
	})

	it('is not blamed for a value that is wrong', async () => {
		const wrong = await post({ projectId: 'p', importToken: 't', type: 'stories', stories: [{ ...row, number: 1, title: '' }] })
		expect(wrong.body.error).toMatch(/^stories\.0\.title: /)
	})
})

describe('a full export', () => {
	it('leaves out only a deadline that is no real date: the story keeps its number, its id and the next number', async () => {
		const source = await project([{ number: 1 }, { number: 7, pivotalId: ID, description: 'v1' }])
		await prisma.story.updateMany({ where: { projectId: source, number: 7 }, data: { type: 'release', deadline: '2026-02-31' } })
		await prisma.project.update({ where: { id: source }, data: { nextStoryNumber: 12 } })
		const row = await prisma.project.findUniqueOrThrow({ where: { id: source }, select: EXPORT_PROJECT_SELECT })
		let text = ''
		for await (const piece of projectExportPieces(prisma, row)) text += piece
		const raw: unknown = JSON.parse(text)
		const file = readProjectExport(raw)
		const start = { type: 'startExport' as const, name: 'Copy', project: file.project, labels: [], epics: [] }
		const { projectId, importToken } = await startExportImport(prisma, me.id, start, 's')
		await importExportStories(prisma, me, projectId, file.stories, { secret: 's', token: importToken })
		const release = await prisma.story.findFirstOrThrow({ where: { projectId, pivotalId: ID } })
		expect(release).toMatchObject({ number: 7, type: 'release', deadline: null })
		expect((await prisma.project.findUniqueOrThrow({ where: { id: projectId } })).nextStoryNumber).toBe(12)
	})

	it('keeps the id through an import, and reads it from the description of an older file', async () => {
		const source = await project([{ number: 1, pivotalId: ID }, { number: 2 }, { number: 3, description: NOTE('187000110') }], {
			old: true,
		})
		const row = await prisma.project.findUniqueOrThrow({ where: { id: source }, select: EXPORT_PROJECT_SELECT })
		let text = ''
		for await (const piece of projectExportPieces(prisma, row)) text += piece
		expect(text).toContain(`"pivotalId":"${ID}"`)
		// Files from before had no such field
		const files = [text, text.replaceAll(/"pivotalId":(?:null|"\d+"),/g, '')]
		const expected = [
			{ 1: ID, 2: null, 3: '187000110' },
			{ 1: null, 2: null, 3: '187000110' },
		]
		for (const [i, json] of files.entries()) {
			const raw: unknown = JSON.parse(json)
			const file = readProjectExport(raw)
			const start = { type: 'startExport' as const, name: 'Copy', project: file.project, labels: [], epics: [] }
			const { projectId, importToken } = await startExportImport(prisma, me.id, start, 's')
			await importExportStories(prisma, me, projectId, file.stories, { secret: 's', token: importToken })
			expect(await idsOf(projectId)).toEqual(expected[i])
			expect((await prisma.project.findUniqueOrThrow({ where: { id: projectId } })).pivotalIdsFrom).toBeNull()
		}
	})
})
