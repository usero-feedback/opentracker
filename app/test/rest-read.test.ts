import type { PrismaClient } from '@prisma/client'
import type { AppLoadContext, LoaderFunctionArgs } from 'react-router'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { addComment } from '~/mcp/tools/addComment'
import { createLabel } from '~/mcp/tools/createLabel'
import { createStory } from '~/mcp/tools/createStory'
import { getStory } from '~/mcp/tools/getStory'
import { listProjects } from '~/mcp/tools/listProjects'
import { listStories } from '~/mcp/tools/listStories'
import { moveStory } from '~/mcp/tools/moveStory'
import { updateStory } from '~/mcp/tools/updateStory'
import type { McpContext } from '~/mcp/types'
import { resetToolCallRateLimit } from '~/mcp/rateLimit'
import { loader as project } from '~/routes/api.projects.$projectId'
import { loader as activity } from '~/routes/api.projects.$projectId.activity'
import { loader as stories } from '~/routes/api.projects.$projectId.stories'
import { loader as story } from '~/routes/api.projects.$projectId.stories.$storyId'
import { loader as storiesById } from '~/routes/api.stories'
import { apiKeyStorageFields } from '~/utils/api-auth.server'
import { testContext } from './context'
import { createTestDb } from './d1'
import { mcpContext, okOf, runTool } from './mcp'

// The AWS SDK doesn't load under vitest; email is unconfigured here anyway
vi.mock('@aws-sdk/client-ses', () => ({ SESClient: class {}, SendEmailCommand: class {} }))

const ROLES = ['owner', 'member', 'viewer'] as const
type Who = (typeof ROLES)[number] | 'stranger'
type Loader = (args: LoaderFunctionArgs) => Promise<unknown>

let prisma: PrismaClient
let dispose: () => Promise<void>
let context: AppLoadContext
let agent: McpContext
const users = {} as Record<Who, { id: string; email: string }>
const keys = {} as Record<Who, string>
let projectId = ''

beforeAll(async () => {
	const test = await createTestDb()
	prisma = test.prisma
	dispose = test.dispose
	context = testContext(test.db)
	for (const who of [...ROLES, 'stranger'] as const) {
		users[who] = await prisma.user.create({ data: { email: `${who}@example.com`, password: 'x' } })
		keys[who] = `lt_${crypto.randomUUID()}`
		await prisma.apiKey.create({
			data: { userId: users[who].id, name: `rest ${who}`, ...(await apiKeyStorageFields(keys[who])) },
		})
	}
	agent = await mcpContext(prisma, users.member, 'builder')
})

afterAll(async () => {
	await prisma.$disconnect()
	await dispose()
})

async function newProject(name: string, isPublic = false): Promise<string> {
	const created = await prisma.project.create({ data: { name, isPublic, userId: users.owner.id } })
	await prisma.projectMember.createMany({ data: ROLES.map(role => ({ projectId: created.id, userId: users[role].id, role })) })
	return created.id
}

beforeEach(async () => {
	resetToolCallRateLimit()
	projectId = await newProject('Acme')
})

const Answer = z.object({ data: z.record(z.string(), z.unknown()), init: z.object({ status: z.number() }).nullish() })

async function get(loader: Loader, { who = 'viewer' as Who | null, query = '', params = {} } = {}) {
	const headers = who ? { Authorization: `Bearer ${keys[who]}` } : undefined
	const request = new Request(`http://localhost/api/projects/${projectId}${query}`, { headers })
	try {
		const answer = Answer.parse(await loader({ request, params: { projectId, ...params }, context }))
		return { status: answer.init?.status ?? 200, body: answer.data }
	} catch (thrown) {
		if (!(thrown instanceof Response)) throw thrown
		return { status: thrown.status, body: {} }
	}
}

const file = async (args: Record<string, unknown>) => String(okOf(await runTool(createStory, { projectId, ...args }, agent)).id)

const Activity = z.object({
	activity: z.array(
		z.object({
			id: z.string(),
			story: z.object({ id: z.string(), number: z.number(), title: z.string(), url: z.string() }),
			at: z.string(),
			actor: z.string(),
			actorType: z.string(),
			field: z.string(),
			oldValue: z.string().nullable(),
			newValue: z.string().nullable(),
		}),
	),
	nextCursor: z.string().nullable(),
})
const Titles = z.object({ stories: z.array(z.object({ title: z.string() })) })

describe('REST reads', () => {
	it('answer any member, 404 a stranger even on a public board, and 401 without a key', async () => {
		const open = await newProject('Open', true)
		for (const id of [projectId, open]) {
			const storyId = await file({ projectId: id, title: 'Hush' })
			const params = { projectId: id, storyId }
			for (const loader of [project, stories, story, activity]) {
				for (const who of ROLES) expect((await get(loader, { who, params })).status, who).toBe(200)
				expect(await get(loader, { who: 'stranger', params })).toEqual({ status: 404, body: { error: 'Project not found' } })
				expect((await get(loader, { who: null, params })).status).toBe(401)
			}
		}
	})

	it('give exactly what the MCP gives', async () => {
		await runTool(createLabel, { projectId, name: 'billing' }, agent)
		const id = await file({ title: 'Charge tax', state: 'started', labels: ['billing'] })
		await runTool(addComment, { projectId, storyId: id, content: 'Half done' }, agent)
		await runTool(updateStory, { projectId, storyId: id, state: 'rejected', reason: 'No totals' }, agent)
		const viewer = await mcpContext(prisma, users.viewer, `viewer ${crypto.randomUUID()}`)

		expect((await get(story, { params: { storyId: id } })).body).toEqual(
			okOf(await runTool(getStory, { projectId, storyId: id }, viewer)),
		)
		expect((await get(stories)).body).toEqual(okOf(await runTool(listStories, { projectId }, viewer)))
		const { projects } = okOf(await runTool(listProjects, {}, viewer))
		expect(projects).toContainEqual((await get(project)).body)
		expect((await get(project)).body).toMatchObject({ name: 'Acme', role: 'viewer', storiesByState: { rejected: 1 } })
	})

	it('filter and page stories from the query', async () => {
		await runTool(createLabel, { projectId, name: 'ui' }, agent)
		await file({ title: 'One', labels: ['ui'] })
		await file({ title: 'Two', type: 'bug' })
		await file({ title: 'Three', state: 'started' })
		await file({ title: 'Four', state: 'accepted' })
		const titles = async (query: string) =>
			Titles.parse((await get(stories, { who: 'member', query })).body).stories.map(s => s.title)
		expect(await titles('?label=ui')).toEqual(['One'])
		expect(await titles('?type=bug')).toEqual(['Two'])
		expect(await titles('?state=accepted')).toEqual(['Four'])
		expect(await titles('?search=thr')).toEqual(['Three'])
		expect(await titles('?owner=me')).toEqual(['Three'])

		const first = (await get(stories, { query: '?limit=2' })).body
		expect(first).toMatchObject({ totalCount: 3, returned: 2, hasMore: true, nextOffset: 2 })
		expect((await get(stories, { query: '?limit=2&offset=2' })).body).toMatchObject({
			returned: 1,
			hasMore: false,
			nextOffset: null,
		})
	})

	it('400 a bad or misspelt parameter', async () => {
		for (const query of [
			'?state=done',
			'?limit=0',
			'?limit=201',
			'?limit=ten',
			'?offset=-1',
			'?lable=ui',
			'?owner=nobody@example.com',
		])
			expect((await get(stories, { query })).status, query).toBe(400)
		for (const query of ['?limit=201', '?cursor=x', '?cursor=yesterday_1', '?before=1'])
			expect((await get(activity, { query })).status, query).toBe(400)
	})

	it("404 a story that is missing or in another project, even one the key's user can open", async () => {
		const elsewhere = await file({ projectId: await newProject('Other'), title: 'Elsewhere' })
		for (const storyId of ['nope', elsewhere])
			expect(await get(story, { params: { storyId } })).toEqual({ status: 404, body: { error: 'Story not found' } })
	})

	it('list only this project in activity, newest first, with the story and who did it', async () => {
		await file({ projectId: await newProject('Other'), title: 'Elsewhere' })
		const id = await file({ title: 'Invoices' })
		await runTool(updateStory, { projectId, storyId: id, title: 'Invoices, paid' }, agent)
		const { activity: changes, nextCursor } = Activity.parse((await get(activity)).body)
		expect(changes).toMatchObject([
			{ field: 'title', oldValue: 'Invoices', newValue: 'Invoices, paid', actor: 'builder', actorType: 'apiKey' },
			{ field: 'created', oldValue: null, newValue: 'Invoices' },
		])
		expect(changes[0]?.story).toEqual({
			id,
			number: 1,
			title: 'Invoices, paid',
			url: `http://localhost/tracker/${projectId}?story=1`,
		})
		expect(nextCursor).toBeNull()
	})

	it('never show a moved story in its old project, even for an edit recorded there as it moved', async () => {
		const id = await file({ title: 'Secret plans' })
		const toProjectId = await newProject('New home')
		okOf(await runTool(moveStory, { projectId, storyId: id, toProjectId }, agent))
		await prisma.storyEvent.create({ data: { storyId: id, projectId, actorLabel: 'late', field: 'title', newValue: 'Late' } })
		expect((await get(activity)).body).toEqual({ activity: [], nextCursor: null })
		const moved = Activity.parse((await get(activity, { params: { projectId: toProjectId } })).body)
		expect(moved.activity.map(c => c.field)).toContain('project')
	})

	it('page activity without a repeat or a gap, through changes of the same moment and new ones arriving', async () => {
		const at = new Date('2026-12-18T09:00:00.000Z')
		const made = Array.from({ length: 230 }, (_, i) => ({ id: `s${i}-${projectId}`, number: i + 1 }))
		for (const s of made) await prisma.story.create({ data: { ...s, projectId, title: `S${s.number}`, type: 'chore' } })
		const row = (storyId: string, createdAt: Date) =>
			prisma.storyEvent.create({ data: { storyId, projectId, actorLabel: 'import', field: 'created', newValue: 'x', createdAt } })
		for (const [i, s] of made.entries()) await row(s.id, i < 115 ? at : new Date(at.getTime() + i))

		const seen: string[] = []
		let query = '?limit=200'
		for (let page = 0; page < 5; page++) {
			const { activity: changes, nextCursor } = Activity.parse((await get(activity, { query })).body)
			seen.push(...changes.map(c => c.story.id))
			await row(made[0]?.id ?? '', new Date(at.getTime() + 10_000 + page))
			if (nextCursor === null) break
			query = `?limit=30&cursor=${encodeURIComponent(nextCursor)}`
		}
		expect(seen).toHaveLength(230)
		expect(new Set(seen).size).toBe(230)
	})
})

describe('stories by id', () => {
	const ask = (who: Who | null, ...ids: string[]) => get(storiesById, { who, query: `?ids=${ids.join(',')}` })

	it('tell anyone on the project where a story stands, and a stranger nothing, on a public board too', async () => {
		const open = await newProject('Open', true)
		const id = await file({ projectId: open, title: 'Charge tax', state: 'started', description: 'From ana@example.com' })
		const found = {
			stories: [
				{
					id,
					projectId: open,
					number: 1,
					title: 'Charge tax',
					state: 'started',
					acceptedAt: null,
					finishedAt: null,
					url: `http://localhost/tracker/${open}?story=1`,
				},
			],
		}
		for (const who of ROLES) expect(await ask(who, id), who).toEqual({ status: 200, body: found })
		expect(await ask('stranger', id)).toEqual({ status: 200, body: { stories: [] } })
		expect((await ask(null, id)).status).toBe(401)
	})

	it('say when a story was accepted, until it is sent back', async () => {
		const id = await file({ title: 'Charge tax' })
		const before = Date.now()
		okOf(await runTool(updateStory, { projectId, storyId: id, state: 'accepted' }, agent))
		const Accepted = z.object({ stories: z.tuple([z.object({ state: z.literal('accepted'), acceptedAt: z.iso.datetime() })]) })
		const [story] = Accepted.parse((await ask('viewer', id)).body).stories
		expect(Date.parse(story.acceptedAt)).toBeGreaterThanOrEqual(before - 1000)
		okOf(await runTool(updateStory, { projectId, storyId: id, state: 'rejected' }, agent))
		expect((await ask('viewer', id)).body).toMatchObject({ stories: [{ state: 'rejected', acceptedAt: null }] })
	})

	it('say since when a finished story waits, until it is accepted', async () => {
		const id = await file({ title: 'Charge tax', state: 'finished' })
		const Waiting = z.object({ stories: z.tuple([z.object({ finishedAt: z.iso.datetime() })]) })
		const [{ finishedAt }] = Waiting.parse((await ask('viewer', id)).body).stories
		okOf(await runTool(updateStory, { projectId, storyId: id, state: 'delivered' }, agent))
		expect((await ask('viewer', id)).body).toMatchObject({ stories: [{ state: 'delivered', finishedAt }] })
		okOf(await runTool(updateStory, { projectId, storyId: id, state: 'accepted' }, agent))
		expect((await ask('viewer', id)).body).toMatchObject({ stories: [{ state: 'accepted', finishedAt: null }] })
	})

	it('follow a story to another project under the same id', async () => {
		const id = await file({ title: 'On the move' })
		const toProjectId = await newProject('New home')
		await file({ projectId: toProjectId, title: 'Here first' })
		okOf(await runTool(moveStory, { projectId, storyId: id, toProjectId }, agent))
		expect((await ask('viewer', id)).body).toMatchObject({ stories: [{ id, projectId: toProjectId, number: 2 }] })
	})

	it('leave out what is missing, and take 1 to 50 ids and nothing else', async () => {
		const [one, closed] = [await file({ title: 'One' }), await file({ title: 'Closed' })]
		okOf(await runTool(updateStory, { projectId, storyId: closed, state: 'closed' }, agent))
		const { stories: found } = z
			.object({ stories: z.array(z.object({ id: z.string(), state: z.string() })) })
			.parse((await ask('member', one, closed, 'nope', one)).body)
		expect(found.map(s => `${s.id} ${s.state}`).sort()).toEqual([`${one} unscheduled`, `${closed} closed`].sort())

		const many = Array.from({ length: 51 }, (_, i) => `id-${i}`)
		expect((await ask('member', ...many.slice(1))).status).toBe(200)
		expect((await ask('member', ...many)).status).toBe(400)
		for (const query of ['', '?ids=', '?ids=,', `?ids=${one}&state=accepted`])
			expect((await get(storiesById, { who: 'member', query })).status, query).toBe(400)
	})
})
