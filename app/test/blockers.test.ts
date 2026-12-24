import type { PrismaClient } from '@prisma/client'
import type { AppLoadContext } from 'react-router'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { z } from 'zod'
import { agentActor } from '~/mcp/access'
import { getPlan } from '~/mcp/tools/getPlan'
import { getStory } from '~/mcp/tools/getStory'
import { listStories } from '~/mcp/tools/listStories'
import { moveStory } from '~/mcp/tools/moveStory'
import { reorderStory } from '~/mcp/tools/reorderStory'
import { claimStory, nextStory, pickNext } from '~/mcp/tools/nextStory'
import { updateStory } from '~/mcp/tools/updateStory'
import type { McpContext } from '~/mcp/types'
import { action, loader } from '~/routes/tracker.$projectId'
import { loader as historyLoader } from '~/routes/tracker.$projectId_.history'
import { openBlockers } from '~/utils/blockers'
import { applyBlockers, planBlockers } from '~/utils/blockers.server'
import { jsonToFormData } from '~/utils/deserialise'
import { projectStats, STATS_PROJECT_SELECT } from '~/utils/overview.server'
import { searchStories } from '~/utils/story-search.server'
import type { StoryState } from '~/utils/tracker-db.server'
import { buildPayloads, storySnapshots } from '~/webhooks/payload.server'
import { queueWebhooksThrough, type QueuedEvent } from '~/webhooks/queue.server'
import { notifyWritesThrough, type LiveChanges } from '~/live/notify.server'
import { sessionCookie, testContext } from './context'
import { applyMigrations, countingClient, createEmptyDb, createTestDb, MIGRATION_FILES, rowReadingClient } from './d1'
import { errorOf, mcpContext, okOf, runTool } from './mcp'

let test: Awaited<ReturnType<typeof createTestDb>>
let prisma: PrismaClient
let context: AppLoadContext
let user: { id: string; email: string }
let cookie: string
let me: McpContext
let projectId: string
const events: QueuedEvent[] = []
const changed: LiveChanges = new Map()

beforeAll(async () => {
	test = await createTestDb()
	prisma = test.prisma
	context = testContext(test.db)
	user = await prisma.user.create({ data: { email: 'me@example.com', password: 'x' } })
	cookie = await sessionCookie(context, user)
	me = await mcpContext(prisma, user)
	queueWebhooksThrough(prisma, events)
	notifyWritesThrough(prisma, changed)
})
afterAll(async () => {
	await prisma.$disconnect()
	await test.dispose()
})

const newProject = async (isPublic = false) =>
	(
		await prisma.project.create({
			data: { name: 'Blockers', userId: user.id, isPublic, members: { create: [{ userId: user.id, role: 'owner' }] } },
		})
	).id
beforeEach(async () => {
	projectId = await newProject(true)
	events.length = 0
	changed.clear()
})

/** Story ids are `<project>-<number>`, in board order by number. */
async function add(number: number, state: StoryState = 'unstarted', project = projectId): Promise<string> {
	const id = `${project}-${number}`
	const acceptedAt = state === 'accepted' ? new Date() : null
	await prisma.story.create({
		data: {
			id,
			projectId: project,
			number,
			title: `Story ${number}`,
			type: 'feature',
			state,
			iteration: 1,
			position: number,
			acceptedAt,
		},
	})
	await prisma.project.update({ where: { id: project }, data: { nextStoryNumber: number + 1 } })
	return id
}
const link = (storyId: string, blockerId: string, project = projectId) =>
	prisma.storyBlocker.create({ data: { storyId, blockerId, projectId: project } })
const setState = (id: string, state: StoryState) => prisma.story.update({ where: { id }, data: { state } })

async function board(as: string | null = cookie, project = projectId) {
	const headers = new Headers(as ? { Cookie: as } : {})
	const result = await loader({
		request: new Request(`http://localhost/tracker/${project}`, { headers }),
		params: { projectId: project },
		context,
	})
	if (result instanceof Response) throw new Error('no board')
	const { currentStories, iceboxStories, acceptedStories } = result.data
	const stories = [...currentStories, ...iceboxStories, ...acceptedStories]
	return (id: string) => {
		const story = stories.find(s => s.id === id)
		if (!story) throw new Error(`no ${id} on the board`)
		return story
	}
}
const waitsFor = (story: { blockers?: Parameters<typeof openBlockers>[0]['blockers'] }) => openBlockers(story).map(b => b.number)

async function act(body: Record<string, unknown>) {
	const request = new Request(`http://localhost/tracker/${projectId}`, {
		method: 'POST',
		headers: { Cookie: cookie },
		body: jsonToFormData(body),
	})
	const result = await action({ request, params: { projectId }, context })
	return { status: result.init?.status ?? 200, error: 'error' in result.data ? result.data.error : null }
}
async function history(
	id: string,
	{ as = cookie, asks = true, moves = false }: { as?: string | null; asks?: boolean; moves?: boolean } = {},
) {
	const headers = new Headers(as ? { Cookie: as } : {})
	const url = `http://localhost/tracker/${projectId}/history?story=${id}${asks ? '&blockers=1' : ''}${moves ? '&moves=1' : ''}`
	return (await historyLoader({ request: new Request(url, { headers }), params: { projectId }, context })).data.entries
}

const BlockedBy = z.array(z.object({ id: z.string(), number: z.number(), title: z.string(), state: z.string() }))
const Json = z.object({ blocked: z.boolean(), blockedReason: z.string().nullable(), blockedBy: BlockedBy })
const read = async (storyId: string) => Json.parse(okOf(await runTool(getStory, { projectId, storyId }, me)))
const setBlockedBy = (storyId: string, blockedBy: string[]) => runTool(updateStory, { projectId, storyId, blockedBy }, me)

describe('what blocks a story', () => {
	it('is every story it waits for until that one is accepted, and again when it leaves accepted, with nothing written to the story', async () => {
		const [a, b, c] = [await add(1), await add(2, 'started'), await add(3, 'delivered')]
		expect(await act({ type: 'addBlocker', storyId: a, blocker: '#2' })).toMatchObject({ status: 200 })
		expect(await act({ type: 'addBlocker', storyId: a, blocker: 'TR-3' })).toMatchObject({ status: 200 })
		const before = await prisma.story.findUniqueOrThrow({ where: { id: a } })
		expect(waitsFor((await board())(a))).toEqual([2, 3])

		await act({ type: 'transition', storyId: c, action: 'accept' })
		expect(waitsFor((await board())(a))).toEqual([2])
		await runTool(updateStory, { projectId, storyId: b, state: 'accepted' }, me)
		expect(waitsFor((await board())(a))).toEqual([])
		expect((await read(a)).blocked).toBe(false)
		// Still listed, as done
		expect((await read(a)).blockedBy.map(x => x.state)).toEqual(['accepted', 'accepted'])

		await runTool(updateStory, { projectId, storyId: b, state: 'rejected' }, me)
		expect(waitsFor((await board())(a))).toEqual([2])
		expect((await read(a)).blocked).toBe(true)
		expect(await prisma.story.findUniqueOrThrow({ where: { id: a } })).toEqual(before)
	})

	it('a note only replaces the ones it was typed over, never a teammate’s', async () => {
		const a = await add(1)
		const reasonOf = async () => (await prisma.story.findUniqueOrThrow({ where: { id: a } })).blockedReason
		const set = (reason: string | null, versions: string[]) => act({ type: 'setBlocked', storyId: a, reason, versions })
		expect(await set('Keys', [''])).toEqual({ status: 200, error: null })
		const refused = { status: 409, error: 'Someone else changed this. Yours is kept as a draft.' }
		expect(await set('Mine', [''])).toEqual(refused)
		expect(await set(null, ['Old'])).toEqual(refused)
		expect(await reasonOf()).toBe('Keys')
		expect((await set('Bank keys', ['Old', 'Keys'])).status).toBe(200)
		expect((await set(null, ['Bank keys'])).status).toBe(200)
		expect(await reasonOf()).toBeNull()
		expect((await history(a)).map(h => [h.oldValue, h.newValue])).toEqual([
			['Bank keys', null],
			['Keys', 'Bank keys'],
			[null, 'Keys'],
		])
	})

	it('leaves the typed note alone, and either one blocks', async () => {
		const [a, b] = [await add(1), await add(2)]
		await act({ type: 'setBlocked', storyId: a, reason: 'Bank keys' })
		await act({ type: 'addBlocker', storyId: a, blocker: b })
		expect(await read(a)).toMatchObject({ blocked: true, blockedReason: 'Bank keys', blockedBy: [{ id: b }] })
		await setState(b, 'accepted')
		expect((await read(a)).blocked).toBe(true)
		await setState(b, 'started')
		await act({ type: 'setBlocked', storyId: a, reason: null })
		expect(await read(a)).toMatchObject({ blocked: true, blockedReason: null, blockedBy: [{ id: b }] })
		await act({ type: 'removeBlocker', storyId: a, blockerId: b })
		expect(await read(a)).toMatchObject({ blocked: false, blockedBy: [] })
	})

	it('sends no list for a story that waits for nothing, so a big board stays small', async () => {
		const a = await add(1)
		expect((await board())(a)).not.toHaveProperty('blockers')
	})

	it('tells open boards about the change', async () => {
		const [a, b] = [await add(1), await add(2)]
		await setBlockedBy(a, [b])
		expect([...changed.keys()]).toEqual([projectId])
		changed.clear()
		await runTool(updateStory, { projectId, storyId: b, state: 'accepted' }, me)
		expect([...changed.keys()]).toEqual([projectId])
	})
})

describe('refusals', () => {
	it('refuses itself, a loop however long, and a loop through an accepted story', async () => {
		const [a, b, c] = [await add(1), await add(2), await add(3)]
		expect(await act({ type: 'addBlocker', storyId: a, blocker: '1' })).toEqual({
			status: 400,
			error: "TR-1 can't wait for itself.",
		})
		expect(errorOf(await setBlockedBy(a, [a]))).toBe("TR-1 can't wait for itself.")
		await act({ type: 'addBlocker', storyId: a, blocker: b })
		expect(await act({ type: 'addBlocker', storyId: b, blocker: a })).toEqual({
			status: 409,
			error: "TR-2 can't wait for TR-1: TR-1 already waits for TR-2, so they would wait for each other.",
		})
		await act({ type: 'addBlocker', storyId: b, blocker: c })
		expect(errorOf(await setBlockedBy(c, [a]))).toBe(
			"TR-3 can't wait for TR-1: TR-1 already waits for TR-2, which waits for TR-3, so they would wait for each other.",
		)
		// It would come back the moment TR-2 is reopened
		await setState(b, 'accepted')
		expect(errorOf(await setBlockedBy(c, [a]))).toContain('would wait for each other')
		expect(await prisma.storyBlocker.count({ where: { projectId } })).toBe(2)
	})

	it('refuses an add that closes a loop someone else began after it was checked', async () => {
		const [a, b] = [await add(1), await add(2)]
		const checked = await planBlockers(prisma, projectId, b, { set: [a] })
		if (!checked.ok) throw new Error('it looked fine')
		okOf(await setBlockedBy(a, [b]))
		expect(await applyBlockers(prisma, projectId, b, checked)).toMatchObject({ ok: false, status: 409 })
		expect(await prisma.storyBlocker.findMany({ where: { projectId }, select: { storyId: true } })).toEqual([{ storyId: a }])
	})

	/** Adds both at once: each is checked before either is saved, and neither looks at what is saved until both have written. */
	async function addTogether(adds: ReadonlyArray<{ to: string; blocker: string }>) {
		const plans = await Promise.all(adds.map(({ to, blocker }) => planBlockers(prisma, projectId, to, { add: { id: blocker } })))
		const rows = () => prisma.storyBlocker.count({ where: { projectId } })
		const before = await rows()
		let bothIn: Promise<void> | undefined
		const waitForBoth = async () => {
			while ((await rows()) < before + adds.length) await new Promise(resolve => setTimeout(resolve, 5))
		}
		const { client } = countingClient(test.db, sql => (sql.startsWith('SELECT') ? (bothIn ??= waitForBoth()) : Promise.resolve()))
		const results = await Promise.all(
			plans.map((plan, i) => {
				if (!plan.ok) throw new Error(plan.error)
				return applyBlockers(client, projectId, adds[i].to, plan)
			}),
		)
		await client.$disconnect()
		return { kept: (await rows()) - before, saved: results.filter(r => r.ok).length, results }
	}

	it('never keeps both of two adds at the same time that make a loop together', async () => {
		const [a, b] = [await add(1), await add(2)]
		const { kept, saved, results } = await addTogether([
			{ to: a, blocker: b },
			{ to: b, blocker: a },
		])
		expect(kept).toBeLessThan(2)
		expect(saved).toBe(kept)
		expect(results.find(r => !r.ok)).toMatchObject({ status: 409, error: expect.stringContaining('would wait for each other') })
	})

	it('never keeps both of two adds at the same time for the last place', async () => {
		const a = await add(1)
		const others = await Promise.all(Array.from({ length: 21 }, (_, i) => add(i + 2)))
		okOf(await setBlockedBy(a, others.slice(0, 19)))
		const { kept, saved, results } = await addTogether([
			{ to: a, blocker: others[19] },
			{ to: a, blocker: others[20] },
		])
		expect(kept).toBeLessThan(2)
		expect(saved).toBe(kept)
		expect(results.find(r => !r.ok)).toMatchObject({ status: 409, error: 'A story can wait for at most 20 others.' })
	})

	it('swaps a full set for another in one go, though both are there for a moment', async () => {
		const a = await add(1)
		const others = await Promise.all(Array.from({ length: 40 }, (_, i) => add(i + 2)))
		okOf(await setBlockedBy(a, others.slice(0, 20)))
		okOf(await setBlockedBy(a, others.slice(20)))
		expect((await read(a)).blockedBy.map(s => s.number)).toEqual(Array.from({ length: 20 }, (_, i) => i + 22))
	})

	it("refuses another project's story by id or number, writing nothing else in the call either", async () => {
		const other = await newProject()
		const [a, theirs] = [await add(1), await add(77, 'unstarted', other)]
		expect(await act({ type: 'addBlocker', storyId: a, blocker: theirs })).toEqual({
			status: 404,
			error: "That story isn't in this project.",
		})
		expect(await act({ type: 'addBlocker', storyId: a, blocker: '77' })).toEqual({
			status: 404,
			error: "TR-77 isn't in this project.",
		})
		expect(await act({ type: 'addBlocker', storyId: a, blocker: '99999999999' })).toMatchObject({ status: 404 })
		expect(await act({ type: 'addBlocker', storyId: theirs, blocker: a })).toMatchObject({ status: 404 })
		expect(await act({ type: 'removeBlocker', storyId: theirs, blockerId: a })).toMatchObject({ status: 404 })
		const refused = await runTool(updateStory, { projectId, storyId: a, title: 'Changed', blockedBy: [theirs] }, me)
		expect(errorOf(refused)).toContain(theirs)
		expect(await prisma.story.findUniqueOrThrow({ where: { id: a } })).toMatchObject({ title: 'Story 1' })
		expect(await prisma.storyBlocker.count({ where: { storyId: { in: [a, theirs] } } })).toBe(0)
	})

	it('takes the same add twice as one, and at most 20', async () => {
		const a = await add(1)
		const others = await Promise.all(Array.from({ length: 21 }, (_, i) => add(i + 2)))
		await Promise.all([setBlockedBy(a, [others[0]]), setBlockedBy(a, [others[0]])])
		expect(await prisma.storyEvent.count({ where: { storyId: a, field: 'blocker' } })).toBe(1)
		okOf(await setBlockedBy(a, others.slice(0, 20)))
		expect(await act({ type: 'addBlocker', storyId: a, blocker: others[20] })).toEqual({
			status: 400,
			error: 'A story can wait for at most 20 others.',
		})
	})
})

describe('a blocker that goes', () => {
	it('stops blocking when it is deleted, and the history says so', async () => {
		const [a, b] = [await add(1), await add(2)]
		await setBlockedBy(a, [b])
		events.length = 0
		await act({ type: 'delete', storyId: b })
		expect(await read(a)).toMatchObject({ blocked: false, blockedBy: [] })
		expect((await history(a)).map(h => [h.oldValue, h.newValue])).toEqual([
			['TR-2', null],
			[null, 'TR-2'],
		])
	})

	it('stops blocking when it moves to another project, both ways round, and takes no names along', async () => {
		const target = await newProject(true)
		const [a, b, c] = [await add(1), await add(2), await add(3)]
		await setBlockedBy(a, [b])
		await setBlockedBy(b, [c])
		events.length = 0
		okOf(await runTool(moveStory, { projectId, storyId: b, toProjectId: target }, me))
		expect(await prisma.storyBlocker.count({ where: { OR: [{ storyId: b }, { blockerId: b }] } })).toBe(0)
		expect(await read(a)).toMatchObject({ blocked: false, blockedBy: [] })
		expect(events.filter(e => e.projectId === projectId && e.kind === 'story')).toMatchObject([
			{ storyId: a, changes: [{ field: 'blocker', oldValue: 'TR-2', newValue: null }] },
		])

		// TR-3 is another story there, so its visitors don't get the number; the team does
		projectId = target
		const seen = async (as: string | null) =>
			(await history(b, { as })).filter(h => h.field === 'blocker').map(h => h.oldValue ?? h.newValue)
		expect(await seen(null)).toEqual([null, null])
		expect(await seen(cookie)).toEqual(['TR-3', 'TR-3'])
	})

	it('is ignored when an older version moved a story and left the rows, and the pair can be set again', async () => {
		const secret = await newProject()
		const [a, b] = [await add(1), await add(2)]
		await link(a, b)
		await prisma.story.update({ where: { id: b }, data: { projectId: secret } })
		for (const as of [cookie, null]) expect((await board(as))(a)).not.toHaveProperty('blockers')
		expect(await read(a)).toMatchObject({ blocked: false, blockedBy: [] })
		expect(okOf(await runTool(nextStory, { projectId, start: false }, me)).story).toMatchObject({ id: a })
		const found = await searchStories(prisma, projectId, 'is:blocked', { access: 'owner', userId: user.id }, { limit: 10 })
		expect(found).toMatchObject({ total: 0 })

		// The waiting story follows: the row still says the first project
		await prisma.story.update({ where: { id: a }, data: { projectId: secret } })
		projectId = secret
		expect((await read(a)).blockedBy).toEqual([])
		okOf(await setBlockedBy(a, [b]))
		expect(await read(a)).toMatchObject({ blocked: true, blockedBy: [{ id: b }] })
	})
})

describe('MCP and search', () => {
	it('update_story replaces the set, and list_stories, get_plan and is:blocked agree', async () => {
		const [a, b, c, d] = [await add(1), await add(2), await add(3, 'accepted'), await add(4, 'unscheduled')]
		const set = okOf(await setBlockedBy(a, [b, c]))
		expect(set).toMatchObject({
			blocked: true,
			blockedBy: [{ id: b, number: 2, title: 'Story 2', state: 'unstarted' }, { id: c }],
		})
		expect(okOf(await setBlockedBy(a, [c, d]))).toMatchObject({ blocked: true, blockedBy: [{ id: c }, { id: d }] })
		await runTool(updateStory, { projectId, storyId: b, blockedReason: 'Keys' }, me)

		const list = async (raw: Record<string, unknown>) =>
			z
				.object({ stories: z.array(Json.extend({ number: z.number() })) })
				.parse(okOf(await runTool(listStories, { projectId, ...raw }, me))).stories
		expect((await list({})).map(s => [s.number, s.blocked])).toEqual([
			[1, true],
			[2, true],
			[4, false],
		])
		for (const query of ['is:blocked', 'has:blocker']) expect((await list({ query })).map(s => s.number)).toEqual([1, 2])
		expect((await list({ query: 'no:blockers' })).map(s => s.number)).toEqual([4])
		const { currentIteration } = z
			.object({
				currentIteration: z.object({ stories: z.array(z.object({ number: z.number(), blockedBy: z.array(z.unknown()) })) }),
			})
			.parse(okOf(await runTool(getPlan, { projectId }, me)))
		// Only what is still in the way
		expect(currentIteration.stories.map(s => s.blockedBy)).toEqual([[{ id: d, number: 4 }], []])

		await setState(d, 'accepted')
		expect((await list({ query: 'is:blocked' })).map(s => s.number)).toEqual([2])
		const project = await prisma.project.findUniqueOrThrow({ where: { id: projectId }, select: STATS_PROJECT_SELECT })
		expect((await projectStats(prisma, [project])).get(projectId)?.blocked).toBe(1)
		await setState(d, 'started')
		expect((await projectStats(prisma, [project])).get(projectId)?.blocked).toBe(2)
	})

	const next = async (raw: Record<string, unknown> = {}) => okOf(await runTool(nextStory, { projectId, ...raw }, me))

	it('next_story passes over a waiting story, says what it waits for, and hands it out once that is accepted', async () => {
		const [a, b, c] = [await add(1), await add(2), await add(3)]
		await setBlockedBy(a, [b])
		await setBlockedBy(c, [b])
		expect(await next()).toMatchObject({
			story: { id: b },
			// Only what stood above the pick
			skipped: [{ id: a, number: 1, title: 'Story 1', waitsFor: [{ id: b, number: 2, title: 'Story 2', state: 'started' }] }],
		})
		const empty = await next()
		expect(empty).toMatchObject({ story: null, counts: { blocked: 2 }, skipped: [{ number: 1 }, { number: 3 }] })
		expect(empty.message).toBe(
			'Nothing to pick up: every rejected or unstarted story is blocked (2). #1 waits for #2 (started). #3 waits for #2 (started).',
		)
		await runTool(updateStory, { projectId, storyId: b, state: 'accepted' }, me)
		expect(await next()).toMatchObject({ story: { id: a }, skipped: [] })
	})

	it('names a rejected story that waits before an unstarted pick, and keeps to the type asked for', async () => {
		const [a, , c] = [await add(1, 'started'), await add(2), await add(9, 'rejected')]
		await setBlockedBy(c, [a])
		expect(await next({ start: false })).toMatchObject({ story: { number: 2 }, skipped: [{ number: 9 }] })
		expect(await next({ start: false, type: 'bug' })).toMatchObject({ story: null, counts: { blocked: 0 }, skipped: [] })
	})

	it('a claim fails when the story began waiting after it was picked', async () => {
		const [a, b] = [await add(1), await add(2)]
		const candidate = await pickNext(prisma, projectId, user.id, undefined, [])
		if (candidate?.id !== a) throw new Error('expected the first story')
		await link(a, b)
		expect(await claimStory(prisma, projectId, candidate, agentActor(me))).toBe(false)
	})

	it("next_story reads nothing more for another project's blockers, and a few rows for each of its own", async () => {
		await Promise.all(Array.from({ length: 60 }, (_, i) => add(i + 1)))
		const rows = async () => {
			const reader = rowReadingClient(test.db)
			okOf(await runTool(nextStory, { projectId, start: false }, { ...me, prisma: reader.client }))
			await reader.client.$disconnect()
			return reader.rows()
		}
		// Before counting: a read of this project's members goes one row past them once another project has some
		const other = await newProject()
		const none = await rows()
		await Promise.all(Array.from({ length: 60 }, (_, i) => add(i + 1, 'unstarted', other)))
		for (let i = 1; i < 60; i++) await link(`${other}-${i}`, `${other}-60`, other)
		expect(await rows()).toBe(none)
		for (let i = 31; i < 60; i++) await link(`${projectId}-${i}`, `${projectId}-60`)
		expect(await rows()).toBeGreaterThan(none)
		expect((await rows()) - none).toBeLessThan(29 * 10)
	})
})

describe('visitors, history and webhooks', () => {
	it('shows a visitor of a public board the number of the story in the way', async () => {
		const [a, b] = [await add(1), await add(2)]
		await setBlockedBy(a, [b])
		expect((await board(null))(a).blockers).toEqual([{ id: b, number: 2, title: 'Story 2', state: 'unstarted' }])
		expect(await history(a, { as: null })).toMatchObject([
			{ field: 'blocker', newValue: 'TR-2', actor: 'Agent', revertible: false },
		])
	})

	it('leaves the change out for a tab from before it existed', async () => {
		const [a, b] = [await add(1), await add(2)]
		await setBlockedBy(a, [b])
		await runTool(updateStory, { projectId, storyId: a, title: 'New' }, me)
		expect((await history(a, { asks: false })).map(h => h.field)).toEqual(['title'])
		expect((await history(a)).map(h => h.field)).toEqual(['title', 'blocker'])
	})

	it('sends one webhook entry per blocker added or removed', async () => {
		const [a, b, c, d] = [await add(1), await add(2), await add(3), await add(4)]
		await setBlockedBy(a, [b])
		events.length = 0
		await setBlockedBy(a, [c, d])
		const project = { id: projectId, name: 'Blockers', estimateBugsAndChores: false }
		const payloads = buildPayloads(events, project, await storySnapshots(prisma, projectId, [a]), new Map(), 'https://t.example')
		expect(payloads).toMatchObject([
			{
				event: 'story.updated',
				story: { number: 1 },
				changes: [
					{ field: 'blocker', from: null, to: 'TR-3' },
					{ field: 'blocker', from: null, to: 'TR-4' },
					{ field: 'blocker', from: 'TR-2', to: null },
				],
			},
		])
	})
})

describe('next to moves in history and whose agent is on a story', () => {
	it('leaves out either kind of change a tab does not ask for, and a run of moves hides no blocker from an agent', async () => {
		const ids = [await add(1), await add(2), await add(3)]
		const [a, b] = ids
		await setBlockedBy(a, [b])
		okOf(await runTool(reorderStory, { projectId, storyId: a, to: 'backlog_bottom' }, me))
		const fields = async (asks: boolean, moves: boolean) => (await history(a, { asks, moves })).map(h => h.field)
		expect(await fields(true, true)).toEqual(['position', 'blocker'])
		expect(await fields(true, false)).toEqual(['blocker'])
		expect(await fields(false, true)).toEqual(['position'])
		expect(await fields(false, false)).toEqual([])
		await prisma.storyEvent.createMany({
			data: Array.from({ length: 30 }, () => ({ storyId: a, projectId, actorLabel: 'x', field: 'position', newValue: '{}' })),
		})
		const { history: seen } = z
			.object({ history: z.array(z.object({ field: z.string() })) })
			.parse(okOf(await runTool(getStory, { projectId, storyId: a }, me)))
		expect(seen.map(h => h.field)).toEqual([...Array.from({ length: 5 }, () => 'position'), 'blocker'])
	})

	it('a move to another project takes the links off and leaves the old neighbours behind', async () => {
		const target = await newProject(true)
		const [a, b] = [await add(1), await add(2)]
		await setBlockedBy(a, [b])
		okOf(await runTool(reorderStory, { projectId, storyId: a, to: 'backlog_bottom' }, me))
		okOf(await runTool(moveStory, { projectId, storyId: a, toProjectId: target }, me))
		const rows = await prisma.storyEvent.findMany({ where: { storyId: a, field: 'position' } })
		expect(rows).toMatchObject([{ oldValue: null, newValue: '{"move":"down","above":null,"below":null}' }])
		expect(await prisma.storyBlocker.count({ where: { storyId: a } })).toBe(0)
		projectId = target
		const seen = await history(a, { as: null, moves: true })
		expect(JSON.stringify(seen)).not.toMatch(/TR-2|Story 2/)
	})

	it('names the person behind the agent to the team and never to a visitor, on a story that waits', async () => {
		const [a, b] = [await add(1), await add(2)]
		await setBlockedBy(a, [b])
		await runTool(updateStory, { projectId, storyId: a, state: 'started' }, me)
		expect((await board())(a)).toMatchObject({ startedByPerson: 'me', blockers: [{ id: b }] })
		const seen = (await board(null))(a)
		expect(seen).toMatchObject({ startedBy: 'agent', startedByPerson: null, blockers: [{ id: b }] })
		expect(JSON.stringify(seen)).not.toContain('me@example')
	})
})

describe('migration 0028', () => {
	it('adds a table and changes nothing the version before it reads or writes', async () => {
		const { db, dispose } = await createEmptyDb()
		try {
			const before = MIGRATION_FILES.filter(f => f < '0028')
			await applyMigrations(db, before)
			const schema = async () =>
				(await db.prepare("SELECT name, sql FROM sqlite_master WHERE tbl_name != 'StoryBlocker' ORDER BY name").all()).results
			const old = await schema()
			await applyMigrations(
				db,
				MIGRATION_FILES.filter(f => f.startsWith('0028')),
			)
			expect(await schema()).toEqual(old)
		} finally {
			await dispose()
		}
	})
})
