import { PrismaD1 } from '@prisma/adapter-d1'
import { PrismaClient } from '@prisma/client'
import type { AppLoadContext } from 'react-router'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { createEpic as createEpicTool } from '~/mcp/tools/createEpic'
import { listEpics as listEpicsTool } from '~/mcp/tools/listEpics'
import { listStories } from '~/mcp/tools/listStories'
import { updateEpic as updateEpicTool } from '~/mcp/tools/updateEpic'
import type { McpContext } from '~/mcp/types'
import { action, loader } from '~/routes/tracker.$projectId'
import type { MemberRole } from '~/utils/board-access'
import { jsonToFormData } from '~/utils/deserialise'
import { epicProgress } from '~/utils/epics'
import { listEpics } from '~/utils/epics.server'
import { sessionCookie, testContext } from './context'
import { createTestDb } from './d1'
import { errorOf, mcpContext, okOf, runTool } from './mcp'

// The AWS SDK doesn't load under vitest; email is unconfigured here anyway
vi.mock('@aws-sdk/client-ses', () => ({ SESClient: class {}, SendEmailCommand: class {} }))

const ROLES = ['owner', 'member', 'viewer'] as const satisfies readonly MemberRole[]
type Who = (typeof ROLES)[number] | 'stranger'

let db: Awaited<ReturnType<typeof createTestDb>>['db']
let prisma: PrismaClient
let dispose: () => Promise<void>
let context: AppLoadContext
const users = {} as Record<Who, { id: string; cookie: string; mcp: McpContext }>
let projectId = ''
let number = 0

beforeAll(async () => {
	const test = await createTestDb()
	db = test.db
	prisma = test.prisma
	dispose = test.dispose
	context = testContext(db)
	for (const who of [...ROLES, 'stranger'] as const) {
		const user = await prisma.user.create({ data: { email: `${who}@example.com`, password: 'x' } })
		users[who] = { id: user.id, cookie: await sessionCookie(context, user), mcp: await mcpContext(prisma, user) }
	}
})

afterAll(async () => {
	await prisma.$disconnect()
	await dispose()
})

beforeEach(async () => {
	const project = await prisma.project.create({ data: { name: 'Acme', userId: users.owner.id, isPublic: true } })
	projectId = project.id
	await prisma.projectMember.createMany({ data: ROLES.map(role => ({ projectId, userId: users[role].id, role })) })
	context.liveChanges.clear()
})

function request(who: Who | null, body?: Record<string, unknown>, search = ''): Request {
	const headers = new Headers()
	if (who) headers.set('Cookie', users[who].cookie)
	const url = `http://localhost/tracker/${projectId}${search}`
	return body ? new Request(url, { method: 'POST', headers, body: jsonToFormData(body) }) : new Request(url, { headers })
}

async function act(body: Record<string, unknown>, who: Who | null = 'owner') {
	const result = await action({ request: request(who, body), params: { projectId }, context })
	return { status: result.init?.status ?? 200, data: result.data }
}

const board = async (who: Who | null = 'owner', search = '') =>
	(await loader({ request: request(who, undefined, search), params: { projectId }, context })).data

const epicNames = async () => (await board()).epics.map(e => e.name)

async function epicId(name: string): Promise<string> {
	const epic = (await board()).epics.find(e => e.name === name)
	if (!epic) throw new Error(`no epic ${name}`)
	return epic.id
}

async function addStory(state: string, points: number | null, labelId: string, type = 'feature') {
	number++
	const acceptedAt = state === 'accepted' ? new Date('2020-01-01T00:00:00Z') : null
	return prisma.story.create({
		data: { projectId, number, title: `S${number}`, type, state, points, acceptedAt, labels: { create: [{ labelId }] } },
	})
}

describe('epics on the board', () => {
	it('creates the label with the epic, or takes over the one already there', async () => {
		const ux = await prisma.label.create({ data: { projectId, name: 'ux' } })
		await addStory('unstarted', 2, ux.id)
		expect((await act({ type: 'createEpic', name: 'UX' })).status).toBe(200)
		expect((await act({ type: 'createEpic', name: 'Billing, v2' })).status).toBe(200)
		const data = await board()
		expect(data.epics.map(e => e.name)).toEqual(['ux', 'Billing v2'])
		expect(data.epics[0]).toMatchObject({ labelId: ux.id, progress: { stories: { unstarted: 1 }, points: { unstarted: 2 } } })
		expect(data.labels.map(l => l.name).sort()).toEqual(['Billing v2', 'ux'])

		const again = await act({ type: 'createEpic', name: 'ux' })
		expect(again).toEqual({ status: 409, data: { error: 'There is already an epic called "ux".' } })
		expect(await prisma.epic.count({ where: { projectId } })).toBe(2)
	})

	it('renames the label with the epic, everywhere, and leaves story history alone', async () => {
		await act({ type: 'createEpic', name: 'Billing' })
		await prisma.label.create({ data: { projectId, name: 'taken' } })
		const id = await epicId('Billing')
		const { labelId } = await prisma.epic.findUniqueOrThrow({ where: { id } })
		const story = await addStory('unstarted', 1, labelId)

		expect((await act({ type: 'updateEpic', epicId: id, name: 'Payments' })).status).toBe(200)
		const data = await board()
		expect(data.epics.map(e => e.name)).toEqual(['Payments'])
		expect(data.currentStories[0].labels.map(l => l.name)).toEqual(['Payments'])
		expect(await prisma.storyEvent.count({ where: { storyId: story.id } })).toBe(0)

		expect(await act({ type: 'updateEpic', epicId: id, name: 'TAKEN' })).toEqual({
			status: 409,
			data: { error: 'There is already a label called "taken".' },
		})
		// Its own name in another case is no clash
		expect((await act({ type: 'updateEpic', epicId: id, name: 'payments' })).status).toBe(200)
		expect(await epicNames()).toEqual(['payments'])
	})

	it('saves and clears a description', async () => {
		await act({ type: 'createEpic', name: 'Billing' })
		const id = await epicId('Billing')
		await act({ type: 'updateEpic', epicId: id, description: 'Everything **billing**' })
		expect((await board()).epics[0].description).toBe('Everything **billing**')
		await act({ type: 'updateEpic', epicId: id, description: '' })
		expect((await board()).epics[0].description).toBeNull()
	})

	it('reorders, and tells open boards about every change', async () => {
		for (const name of ['a', 'b', 'c']) await act({ type: 'createEpic', name })
		expect(await epicNames()).toEqual(['a', 'b', 'c'])
		context.liveChanges.clear()
		await act({ type: 'updateEpic', epicId: await epicId('c'), rank: 1 })
		expect(context.liveChanges.has(projectId)).toBe(true)
		expect(await epicNames()).toEqual(['c', 'a', 'b'])
		await act({ type: 'updateEpic', epicId: await epicId('c'), rank: 2 })
		expect(await epicNames()).toEqual(['a', 'c', 'b'])
		context.liveChanges.clear()
		await act({ type: 'deleteEpic', epicId: await epicId('c') })
		expect(context.liveChanges.has(projectId)).toBe(true)
		expect(await epicNames()).toEqual(['a', 'b'])
	})

	it('gives epics added at once their own positions, and reorders ones that tie', async () => {
		const names = Array.from({ length: 8 }, (_, i) => `p${i}`)
		const added = await Promise.all(names.map(name => act({ type: 'createEpic', name })))
		expect(added.map(r => r.status)).toEqual(names.map(() => 200))
		const positions = await prisma.epic.findMany({ where: { projectId }, select: { position: true } })
		expect(new Set(positions.map(p => p.position)).size).toBe(8)

		await prisma.epic.updateMany({ where: { projectId }, data: { position: 0 } })
		for (const rank of [1, 4, 8]) {
			const before = await epicNames()
			const name = before[5]
			const rest = before.filter(n => n !== name)
			await act({ type: 'updateEpic', epicId: await epicId(name), rank })
			expect(await epicNames()).toEqual([...rest.slice(0, rank - 1), name, ...rest.slice(rank - 1)])
		}
	})

	it("counts exactly the stories with each epic's label, in one epic, several or none", async () => {
		const labelIn = (id: string, name: string) => prisma.label.create({ data: { projectId: id, name } })
		const [a, b, empty, plain] = await Promise.all(['a', 'b', 'empty', 'plain'].map(name => labelIn(projectId, name)))
		for (const [position, label] of [a, b, empty].entries()) {
			await prisma.epic.create({ data: { projectId, labelId: label.id, position } })
		}
		const elsewhere = await prisma.project.create({ data: { name: 'Elsewhere', userId: users.owner.id } })
		const theirs = await labelIn(elsewhere.id, 'a')
		await prisma.epic.create({ data: { projectId: elsewhere.id, labelId: theirs.id, position: 0 } })
		await prisma.story.create({
			data: {
				projectId: elsewhere.id,
				number: 1,
				title: 'X',
				type: 'feature',
				points: 8,
				labels: { create: [{ labelId: theirs.id }] },
			},
		})

		const states = ['accepted', 'started', 'finished', 'delivered', 'rejected', 'unstarted', 'unscheduled'] as const
		const types = ['feature', 'bug', 'chore', 'release'] as const
		const points = [null, 0, 1, 2, 8]
		const labelSets = [[a], [b], [a, b], [a, plain], [plain], [], [plain, b, a]]
		const stories = Array.from({ length: 140 }, (_, i) => ({
			state: states[i % 7],
			type: types[i % 4],
			points: points[i % 5],
			labels: labelSets[(i + Math.floor(i / 7)) % 7],
		}))
		for (const { state, type, points, labels } of stories) {
			number++
			const create = labels.map(label => ({ labelId: label.id }))
			await prisma.story.create({ data: { projectId, number, title: 'S', state, type, points, labels: { create } } })
		}
		for (const estimateBugsAndChores of [false, true]) {
			const rules = { estimateBugsAndChores }
			const epics = await listEpics(prisma, projectId, rules)
			expect(epics.map(e => [e.name, e.progress])).toEqual(
				[a, b, empty].map(label => [
					label.name,
					epicProgress(
						stories.filter(s => s.labels.includes(label)),
						rules,
					),
				]),
			)
			expect(epics[0].progress.stories.accepted).toBeGreaterThan(0)
		}
	})

	it('loads with one trip when there are no epics, and never scans every StoryLabel', async () => {
		const rules = { estimateBugsAndChores: false }
		const queries: Array<{ sql: string; values: unknown[] }> = []
		const recorded = new Proxy(db, {
			get(target, prop) {
				if (prop === 'prepare') {
					return (sql: string) => ({
						bind: (...values: unknown[]) => {
							queries.push({ sql, values })
							return target.prepare(sql).bind(...values)
						},
					})
				}
				const value: unknown = Reflect.get(target, prop)
				return typeof value === 'function' ? value.bind(target) : value
			},
		})
		const client = new PrismaClient({ adapter: new PrismaD1(recorded) })
		try {
			expect(await listEpics(client, projectId, rules)).toEqual([])
			// The labels are read beside the epics, so a board with epics doesn't wait for them after
			expect(queries).toHaveLength(2)

			await act({ type: 'createEpic', name: 'Billing' })
			await act({ type: 'createEpic', name: 'Onboarding' })
			const { labelId } = await prisma.epic.findFirstOrThrow({ where: { projectId }, orderBy: { position: 'asc' } })
			await addStory('started', 2, labelId)
			queries.length = 0
			expect((await listEpics(client, projectId, rules))[0].progress.points.inProgress).toBe(2)
			const storyLabelQueries = queries.filter(q => q.sql.includes('StoryLabel'))
			expect(storyLabelQueries).toHaveLength(2)
			for (const { sql, values } of storyLabelQueries) {
				const plan = await db
					.prepare(`EXPLAIN QUERY PLAN ${sql}`)
					.bind(...values)
					.all<{ detail: string }>()
				const steps = plan.results.map(step => step.detail)
				// StoryLabel is looked up by label or by story, never once per story and label
				expect(steps.join('\n')).toMatch(/SEARCH .*StoryLabel\w* \((labelId|storyId)=\?\)/)
				expect(steps.filter(step => step.startsWith('SCAN'))).toEqual([])
			}
		} finally {
			await client.$disconnect()
		}
	})

	it('deletes the epic and keeps its label and stories', async () => {
		await act({ type: 'createEpic', name: 'Billing' })
		const id = await epicId('Billing')
		const { labelId } = await prisma.epic.findUniqueOrThrow({ where: { id } })
		await addStory('unstarted', 1, labelId)
		expect((await act({ type: 'deleteEpic', epicId: id })).status).toBe(200)
		const data = await board()
		expect(data.epics).toEqual([])
		expect(data.currentStories[0].labels.map(l => l.name)).toEqual(['Billing'])
		expect((await act({ type: 'deleteEpic', epicId: id })).status).toBe(404)
	})

	it('moves progress on accept, and follows the bugs and chores setting', async () => {
		await act({ type: 'createEpic', name: 'Billing' })
		const { labelId } = await prisma.epic.findFirstOrThrow({ where: { projectId } })
		const story = await addStory('delivered', 3, labelId)
		await addStory('unstarted', 5, labelId)
		await addStory('unstarted', 2, labelId, 'bug')
		expect((await board()).epics[0].progress.points).toEqual({ accepted: 0, inProgress: 3, unstarted: 5 })
		await act({ type: 'transition', storyId: story.id, action: 'accept' })
		expect((await board()).epics[0].progress.points).toEqual({ accepted: 3, inProgress: 0, unstarted: 5 })
		await prisma.project.update({ where: { id: projectId }, data: { estimateBugsAndChores: true } })
		expect((await board()).epics[0].progress.points).toEqual({ accepted: 3, inProgress: 0, unstarted: 7 })
	})

	it('sends the open epic every story it has accepted, hiding names from the public', async () => {
		await act({ type: 'createEpic', name: 'Billing' })
		const epic = await prisma.epic.findFirstOrThrow({ where: { projectId } })
		const other = await prisma.label.create({ data: { projectId, name: 'other' } })
		const done = await addStory('accepted', 3, epic.labelId)
		await addStory('accepted', 3, other.id)
		await prisma.story.update({ where: { id: done.id }, data: { requestedById: users.owner.id } })
		expect((await board()).epicAccepted).toBeNull()
		const open = (await board(null, `?epic=${epic.id}`)).epicAccepted
		expect(open?.epicId).toBe(epic.id)
		expect(open?.stories.map(s => [s.id, s.requestedBy])).toEqual([[done.id, null]])
		expect((await board('owner', '?epic=gone')).epicAccepted).toEqual({ epicId: 'gone', stories: [] })
	})

	it('lets owners and members edit; viewers and the public only look', async () => {
		await act({ type: 'createEpic', name: 'Billing' })
		const id = await epicId('Billing')
		for (const who of ['viewer', 'stranger', null] as const) {
			expect((await act({ type: 'createEpic', name: 'Nope' }, who)).status).toBe(403)
			expect((await act({ type: 'updateEpic', epicId: id, name: 'Nope' }, who)).status).toBe(403)
			expect((await act({ type: 'deleteEpic', epicId: id }, who)).status).toBe(403)
			expect((await board(who)).epics.map(e => e.name)).toEqual(['Billing'])
		}
		expect((await act({ type: 'updateEpic', epicId: id, name: 'Payments' }, 'member')).status).toBe(200)
	})

	it("can't reach another project's epic", async () => {
		const elsewhere = await prisma.project.create({ data: { name: 'Elsewhere', userId: users.stranger.id } })
		const label = await prisma.label.create({ data: { projectId: elsewhere.id, name: 'theirs' } })
		const epic = await prisma.epic.create({ data: { projectId: elsewhere.id, labelId: label.id, position: 0 } })
		expect((await act({ type: 'updateEpic', epicId: epic.id, name: 'mine' })).status).toBe(404)
		expect((await act({ type: 'deleteEpic', epicId: epic.id })).status).toBe(404)
		expect((await prisma.label.findUniqueOrThrow({ where: { id: label.id } })).name).toBe('theirs')
	})
})

describe('epics over MCP', () => {
	const Epic = z.object({ id: z.string(), name: z.string(), position: z.number() })
	const listed = async (who: Who = 'owner') =>
		z.object({ epics: z.array(Epic) }).parse(okOf(await runTool(listEpicsTool, { projectId }, users[who].mcp))).epics

	it('creates, lists, moves and renames; list_stories filters by the name', async () => {
		const { mcp } = users.owner
		const billing = okOf(await runTool(createEpicTool, { projectId, name: 'billing', description: 'Money' }, mcp))
		expect(billing).toMatchObject({ name: 'billing', description: 'Money', position: 1, stories: { total: 0 } })
		expect(billing.url).toBe(`http://localhost/tracker/${projectId}?epic=${billing.id}`)
		okOf(await runTool(createEpicTool, { projectId, name: 'onboarding', position: 1 }, mcp))
		expect((await listed()).map(e => [e.position, e.name])).toEqual([
			[1, 'onboarding'],
			[2, 'billing'],
		])

		const epicId = String(billing.id)
		const { labelId } = await prisma.epic.findUniqueOrThrow({ where: { id: epicId } })
		await addStory('started', 2, labelId)
		const moved = okOf(await runTool(updateEpicTool, { projectId, epicId, name: 'payments', position: 1 }, mcp))
		expect(moved).toMatchObject({
			name: 'payments',
			position: 1,
			stories: { total: 1, accepted: 0, inProgress: 1, unstarted: 0 },
			points: { total: 2, inProgress: 2 },
		})
		expect(okOf(await runTool(listStories, { projectId, label: 'payments' }, mcp)).totalCount).toBe(1)
	})

	it('explains a taken name, an unknown epic and an empty patch', async () => {
		const { mcp } = users.owner
		const { id } = okOf(await runTool(createEpicTool, { projectId, name: 'billing' }, mcp))
		expect(errorOf(await runTool(createEpicTool, { projectId, name: 'Billing' }, mcp))).toContain('update_epic')
		expect(errorOf(await runTool(updateEpicTool, { projectId, epicId: String(id) }, mcp))).toContain('Nothing to update')
		expect(errorOf(await runTool(updateEpicTool, { projectId, epicId: 'gone', name: 'x' }, mcp))).toContain('list_epics')
	})

	it('reads for a viewer, refuses their writes, and hides the project from a stranger', async () => {
		const { id } = okOf(await runTool(createEpicTool, { projectId, name: 'billing' }, users.member.mcp))
		expect((await listed('viewer')).map(e => e.name)).toEqual(['billing'])
		const rename = { projectId, epicId: String(id), name: 'x' }
		expect(errorOf(await runTool(createEpicTool, { projectId, name: 'y' }, users.viewer.mcp))).toContain('You are a viewer')
		expect(errorOf(await runTool(updateEpicTool, rename, users.viewer.mcp))).toContain('You are a viewer')
		expect(errorOf(await runTool(listEpicsTool, { projectId }, users.stranger.mcp))).toContain('not found')
	})
})
