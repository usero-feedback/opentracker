import type { PrismaClient } from '@prisma/client'
import type { AppLoadContext } from 'react-router'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { agentActor } from '~/mcp/access'
import { resetToolCallRateLimit } from '~/mcp/rateLimit'
import { createStory } from '~/mcp/tools/createStory'
import { getPlan } from '~/mcp/tools/getPlan'
import { getStory } from '~/mcp/tools/getStory'
import { listEpics } from '~/mcp/tools/listEpics'
import { listProjects } from '~/mcp/tools/listProjects'
import { listStories } from '~/mcp/tools/listStories'
import { moveStory } from '~/mcp/tools/moveStory'
import { myWork } from '~/mcp/tools/myWork'
import { nextStory } from '~/mcp/tools/nextStory'
import { reorderStory } from '~/mcp/tools/reorderStory'
import { updateStory } from '~/mcp/tools/updateStory'
import type { McpContext } from '~/mcp/types'
import { action, loader } from '~/routes/tracker.$projectId'
import { loader as burnupLoader } from '~/routes/tracker.$projectId_.burnup'
import { loader as historyLoader } from '~/routes/tracker.$projectId_.history'
import { loader as searchLoader } from '~/routes/tracker.$projectId_.search'
import { notifyWritesThrough, type LiveChanges } from '~/live/notify.server'
import { jsonToFormData } from '~/utils/deserialise'
import { moveStory as moveStoryTo } from '~/utils/move-story.server'
import { myWorkCards, projectStats, STATS_PROJECT_SELECT } from '~/utils/overview.server'
import { exportPivotalCsv, loadExportStories } from '~/utils/pivotal-import/export.server'
import { buildImportPlan } from '~/utils/pivotal-import/mapping'
import { parsePivotalCsv } from '~/utils/pivotal-import/pivotal'
import { placement } from '~/utils/pivotal-import/import.server'
import { CALENDAR_SELECT, projectCalendar } from '~/utils/project-settings'
import { EXPORT_PROJECT_SELECT, projectExportPieces } from '~/utils/project-export/export.server'
import { readProjectExport } from '~/utils/project-export/format'
import { userActor } from '~/utils/story-events.server'
import { createTrackerDb, type StoryState } from '~/utils/tracker-db.server'
import { buildPayloads, storySnapshots } from '~/webhooks/payload.server'
import { queueWebhooksThrough, type QueuedEvent } from '~/webhooks/queue.server'
import { sessionCookie, testContext } from './context'
import { countingClient, createTestDb } from './d1'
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

const newProject = async (isPublic = false) =>
	(
		await prisma.project.create({
			data: { name: 'Closing', userId: user.id, isPublic, members: { create: [{ userId: user.id, role: 'owner' }] } },
		})
	).id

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
beforeEach(async () => {
	projectId = await newProject(true)
	events.length = 0
	changed.clear()
	resetToolCallRateLimit()
})

/** Story ids are `<project>-<number>`, in board order by number. */
async function add(number: number, state: StoryState = 'unstarted', fields: Record<string, unknown> = {}): Promise<string> {
	const id = `${projectId}-${number}`
	await prisma.story.create({
		data: {
			id,
			projectId,
			number,
			title: `Story ${number}`,
			type: 'feature',
			state,
			points: 2,
			iteration: state === 'unscheduled' ? null : 1,
			position: number,
			acceptedAt: state === 'accepted' ? new Date() : null,
			...fields,
		},
	})
	await prisma.project.update({ where: { id: projectId }, data: { nextStoryNumber: number + 1 } })
	return id
}
const row = (id: string) => prisma.story.findUniqueOrThrow({ where: { id } })
const commentsOn = async (storyId: string) =>
	(await prisma.comment.findMany({ where: { storyId }, orderBy: { createdAt: 'asc' } })).map(c => c.content)

async function act(body: Record<string, unknown>) {
	const request = new Request(`http://localhost/tracker/${projectId}`, {
		method: 'POST',
		headers: { Cookie: cookie },
		body: jsonToFormData(body),
	})
	const result = await action({ request, params: { projectId }, context })
	return { status: result.init?.status ?? 200, error: 'error' in result.data ? result.data.error : null }
}
async function board(search = '', as: string | null = cookie) {
	const headers = new Headers(as ? { Cookie: as } : {})
	const request = new Request(`http://localhost/tracker/${projectId}${search}`, { headers })
	return (await loader({ request, params: { projectId }, context })).data
}
const Found = z.object({
	rows: z.array(z.object({ number: z.number(), state: z.string() })),
	total: z.number(),
	acceptedToo: z.number(),
	closedToo: z.number(),
})
async function search(q: string, { as = cookie, closed = true }: { as?: string | null; closed?: boolean } = {}) {
	const params = new URLSearchParams(closed ? { q, closed: '1' } : { q })
	const headers = new Headers(as ? { Cookie: as } : {})
	const request = new Request(`http://localhost/tracker/${projectId}/search?${params}`, { headers })
	const { rows, ...rest } = Found.parse(await searchLoader({ request, params: { projectId }, context }))
	return { numbers: rows.map(r => r.number), ...rest }
}
const historyOf = async (id: string) =>
	(
		await historyLoader({
			request: new Request(`http://localhost/tracker/${projectId}/history?story=${id}`, { headers: { Cookie: cookie } }),
			params: { projectId },
			context,
		})
	).data.entries
const close = (storyId: string, comment?: string) =>
	runTool(
		updateStory,
		comment === undefined ? { projectId, storyId, state: 'closed' } : { projectId, storyId, state: 'closed', comment },
		me,
	)
const db = () => createTrackerDb(prisma, projectId, { actor: userActor(user) })
const Listed = z.object({ stories: z.array(z.object({ number: z.number() })), totalCount: z.number() })
const listed = async (args: Record<string, unknown> = {}) =>
	Listed.parse(okOf(await runTool(listStories, { projectId, ...args }, me))).stories.map(s => s.number)

describe('closing', () => {
	it.each<StoryState>(['unscheduled', 'unstarted', 'started', 'finished', 'delivered', 'rejected'])(
		'takes a %s story off the board and keeps the rest of it',
		async state => {
			const id = await add(1, state)
			await prisma.comment.create({ data: { storyId: id, content: 'Kept' } })
			const before = await row(id)
			expect(await act({ type: 'close', storyId: id })).toEqual({ status: 200, error: null })
			expect(await row(id)).toEqual({ ...before, state: 'closed', updatedAt: expect.any(Date) })
			expect(await commentsOn(id)).toEqual(['Kept'])
			const { currentStories, iceboxStories, acceptedStories, stats } = await board()
			expect([...currentStories, ...iceboxStories, ...acceptedStories]).toEqual([])
			expect(stats).toEqual({ currentCount: 0, iceboxCount: 0, doneCount: 0 })
			expect((await historyOf(id))[0]).toMatchObject({ field: 'state', oldValue: state, newValue: 'closed', revertible: true })
		},
	)

	it.each(['feature', 'bug', 'chore', 'release'])('works the same for a %s', async type => {
		const id = await add(1, 'unstarted', { type, points: null })
		expect((await act({ type: 'close', storyId: id })).status).toBe(200)
		expect((await row(id)).state).toBe('closed')
	})

	it('refuses an accepted story, one already closed and one that is not here, saving no comment', async () => {
		const [accepted, closed] = [await add(1, 'accepted'), await add(2, 'closed')]
		expect(await act({ type: 'close', storyId: accepted, content: 'No' })).toEqual({
			status: 409,
			error: "This story is accepted, so it can't be closed.",
		})
		expect(await act({ type: 'close', storyId: closed, content: 'No' })).toMatchObject({ status: 409 })
		expect(await act({ type: 'close', storyId: 'nowhere', content: 'No' })).toMatchObject({ status: 404 })
		expect((await row(accepted)).state).toBe('accepted')
		expect(await commentsOn(accepted)).toEqual([])
		expect(await commentsOn(closed)).toEqual([])
		expect(events).toEqual([])
	})

	it('is for owners and members only', async () => {
		const id = await add(1)
		const request = new Request(`http://localhost/tracker/${projectId}`, {
			method: 'POST',
			body: jsonToFormData({ type: 'close', storyId: id }),
		})
		expect((await action({ request, params: { projectId }, context })).init?.status).toBe(403)
		expect((await row(id)).state).toBe('unstarted')
	})
})

describe('closing with a comment', () => {
	it('saves both in one request, and tells webhooks about both', async () => {
		const id = await add(1, 'started')
		await act({ type: 'close', storyId: id, content: '  Nobody asked for this  ' })
		expect((await row(id)).state).toBe('closed')
		expect(await commentsOn(id)).toEqual(['Nobody asked for this'])

		const other = await add(2)
		await db().closeStory(other, 'Nor this')
		expect([...changed.keys()]).toEqual([projectId])
		const project = { id: projectId, name: 'Closing', estimateBugsAndChores: false }
		const snapshots = await storySnapshots(prisma, projectId, [other])
		expect(buildPayloads(events, project, snapshots, new Map(), 'https://t.example')).toMatchObject([
			{
				event: 'story.state_changed',
				story: { number: 2, state: 'closed' },
				changes: [{ field: 'state', from: 'unstarted', to: 'closed' }],
			},
			{ event: 'comment.added', comment: { content: 'Nor this' } },
		])
	})

	it('treats an empty box as no comment', async () => {
		const id = await add(1)
		await act({ type: 'close', storyId: id, content: '   ' })
		expect((await row(id)).state).toBe('closed')
		expect(await commentsOn(id)).toEqual([])
	})

	it('leaves the story open when the comment fails to save', async () => {
		const id = await add(1)
		const create = vi.spyOn(prisma.comment, 'create').mockRejectedValueOnce(new Error('no database'))
		await expect(db().closeStory(id, 'Why')).rejects.toThrow('no database')
		create.mockRestore()
		expect((await row(id)).state).toBe('unstarted')
		expect(events).toEqual([])
	})

	it('takes the comment back when the close fails, or when someone accepts the story first', async () => {
		const id = await add(1, 'delivered')
		const broken = db()
		broken.updateStoryFields = () => Promise.reject(new Error('no database'))
		await expect(broken.closeStory(id, 'Why')).rejects.toThrow('no database')
		expect(await commentsOn(id)).toEqual([])
		expect((await row(id)).state).toBe('delivered')

		const late = db()
		const save = late.updateStoryFields.bind(late)
		late.updateStoryFields = async (...args) => {
			await prisma.story.update({ where: { id }, data: { state: 'accepted' } })
			return save(...args)
		}
		expect(await late.closeStory(id, 'Why')).toBe('accepted')
		expect(await commentsOn(id)).toEqual([])
		expect((await row(id)).state).toBe('accepted')
		expect(events).toEqual([])
	})

	it('keeps the comment when the close landed but its answer was lost, or when nobody can tell', async () => {
		const id = await add(1, 'started')
		const lost = db()
		const save = lost.updateStoryFields.bind(lost)
		lost.updateStoryFields = async (...args) => {
			await save(...args)
			throw new Error('connection lost')
		}
		await expect(lost.closeStory(id, 'Why')).rejects.toThrow('connection lost')
		expect((await row(id)).state).toBe('closed')
		expect(await commentsOn(id)).toEqual(['Why'])

		const other = await add(2, 'started')
		const blind = db()
		const read = blind.getStoryState.bind(blind)
		blind.updateStoryFields = () => {
			blind.getStoryState = () => Promise.reject(new Error('still no database'))
			return Promise.reject(new Error('connection lost'))
		}
		await expect(blind.closeStory(other, 'Why')).rejects.toThrow('connection lost')
		expect(await commentsOn(other)).toEqual(['Why'])
		expect((await read(other))?.state).toBe('started')
	})

	it('records the state it really replaced when the story moves meanwhile', async () => {
		const id = await add(1, 'started')
		const late = db()
		const save = late.updateStoryFields.bind(late)
		let raced = false
		late.updateStoryFields = async (...args) => {
			if (!raced) await prisma.story.update({ where: { id }, data: { state: 'finished' } })
			raced = true
			return save(...args)
		}
		expect(await late.closeStory(id, 'Why')).toBe('ok')
		expect(await commentsOn(id)).toEqual(['Why'])
		expect((await historyOf(id))[0]).toMatchObject({ oldValue: 'finished', newValue: 'closed' })
	})

	it('sent twice at once saves one comment', async () => {
		const id = await add(1)
		const results = await Promise.all([db().closeStory(id, 'Why'), db().closeStory(id, 'Why')])
		expect(results.sort()).toEqual(['closed', 'ok'])
		expect(await commentsOn(id)).toEqual(['Why'])
	})
})

describe('reopening', () => {
	it('puts a story from the backlog at the end of the icebox, with no iteration or start', async () => {
		await add(1, 'unscheduled', { position: 7 })
		const id = await add(2, 'started', { startedAt: new Date() })
		await act({ type: 'close', storyId: id })
		expect(await act({ type: 'reopen', storyId: id })).toEqual({ status: 200, error: null })
		expect(await row(id)).toMatchObject({ state: 'unscheduled', iteration: null, startedAt: null, acceptedAt: null })
		expect((await board()).iceboxStories.map(s => s.number)).toEqual([1, 2])
		expect((await historyOf(id))[0]).toMatchObject({ oldValue: 'closed', newValue: 'unscheduled' })
	})

	it('gives a story closed from the icebox its old place there', async () => {
		const [, middle] = [await add(1, 'unscheduled'), await add(2, 'unscheduled'), await add(3, 'unscheduled')]
		await act({ type: 'close', storyId: middle })
		await act({ type: 'reopen', storyId: middle })
		expect((await board()).iceboxStories.map(s => s.number)).toEqual([1, 2, 3])
	})

	it('is fine twice, and a 404 for a story that is not here', async () => {
		const id = await add(1, 'started')
		expect((await act({ type: 'reopen', storyId: id })).status).toBe(200)
		expect((await row(id)).state).toBe('started')
		expect((await act({ type: 'reopen', storyId: 'nowhere' })).status).toBe(404)
	})

	it('reverting the close in history puts it back exactly where it was', async () => {
		const [, second] = [await add(1), await add(2), await add(3)]
		await act({ type: 'close', storyId: second })
		const [closing] = await historyOf(second)
		expect((await act({ type: 'revert', eventId: closing.id })).status).toBe(200)
		expect((await board()).currentStories.map(s => s.number)).toEqual([1, 2, 3])
		expect(await row(second)).toMatchObject({ state: 'unstarted', iteration: 1, position: 2 })
	})

	it('no other change in history takes a closed story out of closed, or closes an accepted one', async () => {
		const id = await add(1, 'unstarted')
		await act({ type: 'transition', storyId: id, action: 'start' })
		await act({ type: 'close', storyId: id })
		const starting = (await historyOf(id)).find(e => e.newValue === 'started')
		expect(starting?.revertible).toBe(false)
		expect((await act({ type: 'revert', eventId: starting?.id })).status).toBe(409)
		expect((await row(id)).state).toBe('closed')

		await act({ type: 'reopen', storyId: id })
		await runTool(updateStory, { projectId, storyId: id, state: 'accepted' }, me)
		expect((await historyOf(id)).find(e => e.oldValue === 'closed')?.revertible).toBe(false)
	})
})

describe('a closed story stays closed', () => {
	it('whatever a tab that missed the close sends', async () => {
		const id = await add(1, 'started')
		await add(2)
		await act({ type: 'close', storyId: id })
		const refused = { status: 409, error: 'This story is closed. Reopen it first.' }
		expect(await act({ type: 'transition', storyId: id, action: 'finish' })).toEqual(refused)
		expect(await act({ type: 'update', storyId: id, state: 'finished', title: 'New' })).toEqual(refused)
		expect((await row(id)).title).toBe('Story 1')
		const spot = { from: 'current', column: 'icebox', above: [], below: [], at: 1 }
		expect(await act({ type: 'reorder', storyId: id, ...spot })).toEqual(refused)
		expect((await act({ type: 'reorder', storyId: id, column: 'icebox', order: 3 })).status).toBe(400)
		expect((await row(id)).state).toBe('closed')
		// Its words can still be corrected, and it can still be talked about
		expect((await act({ type: 'update', storyId: id, title: 'New' })).status).toBe(200)
		expect((await act({ type: 'addComment', storyId: id, content: 'Pity' })).status).toBe(200)
	})

	it('when the close lands between someone else’s read and their write', async () => {
		const id = await add(1, 'started')
		await db().closeStory(id)
		expect(await db().finishStory(id)).toBe(false)
		expect(await db().moveToIcebox(id)).toBe(false)
		expect(await db().acceptStory(id)).toBe(false)
		expect((await row(id)).state).toBe('closed')
	})
})

describe('a close that lands during someone else’s save', () => {
	/** A database where the story is closed just before the first statement like this. */
	const closingBefore = (statement: RegExp, storyId: string) => {
		let closed = false
		return countingClient(test.db, async sql => {
			if (closed || !statement.test(sql)) return
			closed = true
			expect(await db().closeStory(storyId, 'Not doing it')).toBe('ok')
		})
	}
	const STORY_WRITE = /^UPDATE `main`.`Story`/

	it.each([
		{ type: 'transition', action: 'reject', reason: 'Redo it' },
		{ type: 'transition', action: 'accept' },
		{ type: 'update', state: 'accepted' },
	])('refuses $type $action, and says nothing on the story', async sent => {
		const id = await add(1, 'delivered')
		const refused = closingBefore(sent.type === 'update' ? /^UPDATE `main`.`Story`.*`state` = / : STORY_WRITE, id)
		const request = new Request(`http://localhost/tracker/${projectId}`, {
			method: 'POST',
			headers: { Cookie: cookie },
			body: jsonToFormData({ ...sent, storyId: id }),
		})
		const result = await action({ request, params: { projectId }, context: testContext(refused.db) })
		expect(result).toMatchObject({ init: { status: 409 }, data: { error: 'This story is closed. Reopen it first.' } })
		expect((await row(id)).state).toBe('closed')
		expect(await commentsOn(id)).toEqual(['Not doing it'])
	})

	it('refuses an agent’s reject, without its reason', async () => {
		const id = await add(1, 'delivered')
		const agent = { ...me, prisma: closingBefore(STORY_WRITE, id).client }
		const answer = await runTool(updateStory, { projectId, storyId: id, state: 'rejected', reason: 'Redo it' }, agent)
		expect(errorOf(answer)).toContain('This story is closed')
		expect(await commentsOn(id)).toEqual(['Not doing it'])
	})

	it('stays closed in the project it is being moved to', async () => {
		const id = await add(1, 'started')
		const to = await newProject()
		const { client } = closingBefore(/^UPDATE `main`.`Project`/, id)
		const moved = await moveStoryTo(client, id, projectId, to, userActor(user))
		expect(moved).toMatchObject({ state: 'closed', number: expect.any(Number) })
		expect(await row(id)).toMatchObject({ state: 'closed', projectId: to, iteration: null })
		expect(await commentsOn(id)).toEqual(['Not doing it'])
	})
})

describe('what it counts toward', () => {
	it('no velocity, points, plan, burnup or project numbers', async () => {
		await add(1, 'accepted', { points: 3 })
		await add(2, 'started', { points: 1 })
		await add(3, 'closed', { points: 8 })
		await add(4, 'closed', { points: null, type: 'release', deadline: '2026-01-01' })
		const { velocityData, currentStories, epics, stats } = await board()
		expect(stats).toEqual({ currentCount: 1, iceboxCount: 0, doneCount: 1 })
		expect((await board('?view=done')).doneStories?.map(s => s.number)).toEqual([1])
		expect(velocityData.map(v => v.points)).toEqual([3])
		expect(currentStories.map(s => s.number)).toEqual([2])
		expect(epics).toEqual([])
		const plan = z
			.object({ releases: z.array(z.unknown()), currentIteration: z.object({ points: z.number() }) })
			.loose()
			.parse(okOf(await runTool(getPlan, { projectId }, me)))
		expect(plan).toMatchObject({ releases: [], currentIteration: { points: 4 } })
		const response = await burnupLoader({
			request: new Request('http://localhost', { headers: { Cookie: cookie } }),
			params: { projectId },
			context,
		})
		const burnup: unknown = await response.json()
		expect(burnup).toMatchObject({ burnup: expect.arrayContaining([expect.objectContaining({ scope: 4 })]), release: null })
		const project = await prisma.project.findUniqueOrThrow({ where: { id: projectId }, select: STATS_PROJECT_SELECT })
		expect((await projectStats(prisma, [project])).get(projectId)).toMatchObject({
			stories: 2,
			acceptedPoints: 3,
			plannedPoints: 4,
		})
	})

	it('no epic: progress skips it, and one with only closed stories is empty', async () => {
		const label = await prisma.label.create({ data: { projectId, name: 'billing', color: '#112233' } })
		await prisma.epic.create({ data: { projectId, labelId: label.id, position: 1 } })
		const [a, b] = [await add(1, 'accepted'), await add(2, 'unscheduled')]
		await prisma.storyLabel.createMany({ data: [a, b].map(storyId => ({ storyId, labelId: label.id })) })
		const epic = async () => (await board()).epics[0].progress
		expect((await epic()).stories).toEqual({ accepted: 1, inProgress: 0, unstarted: 1 })
		await close(b)
		expect(await epic()).toMatchObject({
			stories: { accepted: 1, inProgress: 0, unstarted: 0 },
			points: { accepted: 2, inProgress: 0, unstarted: 0 },
			unestimated: 0,
		})
		const viaMcp = z.object({ epics: z.array(z.object({ icebox: z.number() }).loose()) })
		expect(viaMcp.parse(okOf(await runTool(listEpics, { projectId }, me))).epics[0].icebox).toBe(0)
		await prisma.story.update({ where: { id: a }, data: { state: 'closed' } })
		expect((await epic()).stories).toEqual({ accepted: 0, inProgress: 0, unstarted: 0 })
	})

	it('nobody’s work: my_work, My work and next_story pass it over', async () => {
		const id = await add(1)
		await prisma.storyOwner.create({ data: { storyId: id, userId: user.id } })
		await close(id)
		const mine = Listed.pick({ stories: true }).parse(okOf(await runTool(myWork, {}, me)))
		expect(mine.stories).toEqual([])
		const projects = [{ id: projectId, name: 'Closing', role: 'owner' as const, estimateBugsAndChores: false }]
		expect(await myWorkCards(prisma, user.id, projects)).toEqual([])
		expect(okOf(await runTool(nextStory, { projectId }, me)).story).toBeNull()
	})
})

describe('a closed blocker', () => {
	it('stops blocking, blocks again once reopened, and stays listed', async () => {
		const [waits, gate] = [await add(1), await add(2)]
		await prisma.storyBlocker.create({ data: { projectId, storyId: waits, blockerId: gate } })
		const Read = z.object({ blocked: z.boolean(), blockedBy: z.array(z.object({ state: z.string() })) })
		const read = async () => Read.parse(okOf(await runTool(getStory, { projectId, storyId: waits }, me)))
		expect((await read()).blocked).toBe(true)
		expect((await search('is:blocked')).numbers).toEqual([1])

		await close(gate)
		expect(await read()).toEqual({ blocked: false, blockedBy: [{ state: 'closed' }] })
		expect((await search('is:blocked')).numbers).toEqual([])
		expect(okOf(await runTool(nextStory, { projectId, start: false }, me)).story).toMatchObject({ number: 1 })

		await act({ type: 'reopen', storyId: gate })
		expect((await read()).blocked).toBe(true)
	})

	it('reaches a page apart from the others, so a tab from before stories could close never draws one', async () => {
		const [waits, gate, open] = [await add(1), await add(2, 'closed'), await add(3)]
		await prisma.storyBlocker.createMany({
			data: [gate, open].map(blockerId => ({ projectId, storyId: waits, blockerId })),
		})
		await prisma.storyOwner.create({ data: { storyId: waits, userId: user.id } })
		const [story] = (await board()).currentStories
		expect(story.blockers?.map(b => b.number)).toEqual([3])
		expect(story.closedBlockers?.map(b => b.number)).toEqual([2])
		const projects = [{ id: projectId, name: 'Closing', role: 'owner' as const, estimateBugsAndChores: false }]
		const [card] = (await myWorkCards(prisma, user.id, projects))[0].groups[0].shown
		expect(card.blockers?.map(b => b.number)).toEqual([3])
		expect(card.closedBlockers?.map(b => b.number)).toEqual([2])
	})
})

describe('finding one', () => {
	beforeEach(async () => {
		await add(1, 'unscheduled', { title: 'Dark mode' })
		await add(2, 'accepted', { title: 'Dark icons' })
		await add(3, 'closed', { title: 'Dark emails', updatedAt: new Date('2026-01-01') })
		await add(4, 'closed', { title: 'Dark invoices', updatedAt: new Date('2026-02-01'), pivotalId: '187000109' })
	})

	it('a search leaves them out and counts them, and state:closed finds them, last closed first', async () => {
		expect(await search('dark')).toEqual({ numbers: [1], total: 1, acceptedToo: 1, closedToo: 2 })
		expect(await search('dark includedone:true')).toEqual({ numbers: [1, 2], total: 2, acceptedToo: 0, closedToo: 2 })
		expect(await search('state:closed')).toEqual({ numbers: [4, 3], total: 2, acceptedToo: 0, closedToo: 0 })
		expect(await search('emails state:closed')).toMatchObject({ numbers: [3], total: 1 })
		expect(await search('state:closed,accepted,unscheduled')).toMatchObject({ numbers: [1, 2, 4, 3], total: 4 })
		expect(await search('dark state:unscheduled')).toMatchObject({ numbers: [1], closedToo: 0 })
		expect(await search('dark -state:closed')).toMatchObject({ numbers: [1], closedToo: 0 })
	})

	it('its number or old Pivotal id finds it, closed or not', async () => {
		expect(await search('#3')).toMatchObject({ numbers: [3], total: 1 })
		expect(await search('187000109')).toMatchObject({ numbers: [4] })
		expect(await search('id:3,1')).toMatchObject({ numbers: [1, 3], total: 2, closedToo: 0 })
		expect(await listed({ search: '#3' })).toEqual([3])
	})

	it('list_stories and REST leave them out unless asked, and page through them', async () => {
		expect(await listed()).toEqual([1])
		expect(await listed({ search: 'dark' })).toEqual([1])
		expect(await listed({ state: 'closed' })).toEqual([3, 4])
		expect(await listed({ query: 'dark', state: 'closed' })).toEqual([4, 3])
		const query = 'state:unscheduled,accepted,closed'
		expect([...(await listed({ query, limit: 3 })), ...(await listed({ query, limit: 3, offset: 3 }))]).toEqual([1, 2, 4, 3])
		expect(await listed({ query, limit: 1, offset: 3 })).toEqual([3])
		expect(okOf(await runTool(listStories, { projectId, query: 'dark' }, me))).toMatchObject({
			acceptedNotShown: 1,
			closedNotShown: 2,
		})
	})

	it('a tab from before stories could close gets none, even by number, since it can’t draw them', async () => {
		expect(await search('#3', { closed: false })).toMatchObject({ numbers: [], total: 0 })
		expect(await search('dark', { closed: false })).toMatchObject({ numbers: [1], closedToo: 0 })
		const page = await board('?story=3')
		expect(page).toMatchObject({ linkedStory: null, missingStory: null, linkedNumber: 3 })
		expect(page.closedStory).toMatchObject({ number: 3, state: 'closed' })
	})

	it('a visitor finds them on a public board and nowhere else', async () => {
		expect(await search('state:closed', { as: null })).toMatchObject({ numbers: [4, 3] })
		expect((await board('?story=3', null)).closedStory).toMatchObject({ number: 3, requestedBy: null, owners: [] })
		await prisma.project.update({ where: { id: projectId }, data: { isPublic: false } })
		await expect(search('state:closed', { as: null })).rejects.toMatchObject({ status: 404 })
		await expect(board('?story=3', null)).rejects.toMatchObject({ status: 302 })
	})
})

describe('agents', () => {
	it('close with a comment and reopen', async () => {
		const id = await add(1, 'started')
		expect(okOf(await close(id, 'Same as #4'))).toMatchObject({ state: 'closed', commentCount: 1 })
		expect(okOf(await close(id))).toMatchObject({ state: 'closed', commentCount: 1 })
		expect((await historyOf(id))[0]).toMatchObject({ actorKind: 'agent', newValue: 'closed' })
		expect(okOf(await runTool(updateStory, { projectId, storyId: id, state: 'unscheduled' }, me))).toMatchObject({
			state: 'unscheduled',
			iteration: null,
		})
	})

	it('are told, and nothing is saved, when they can’t', async () => {
		const [accepted, closed, open] = [await add(1, 'accepted'), await add(2, 'closed'), await add(3)]
		expect(errorOf(await close(accepted, 'No'))).toContain("accepted, so it can't be closed")
		expect(errorOf(await close(closed, 'More'))).toContain('add_comment')
		const finish = { projectId, storyId: closed, state: 'finished', title: 'New' }
		expect(errorOf(await runTool(updateStory, finish, me))).toContain('reopen it with state "unscheduled"')
		expect(await row(closed)).toMatchObject({ state: 'closed', title: 'Story 2' })
		expect(errorOf(await runTool(updateStory, { projectId, storyId: open, state: 'started', comment: 'Hm' }, me))).toContain(
			'only goes with state "closed"',
		)
		expect((await row(open)).state).toBe('unstarted')
		expect(await prisma.comment.count({ where: { story: { projectId } } })).toBe(0)
		expect(() => runTool(createStory, { projectId, title: 'Born closed', state: 'closed' }, me)).toThrow('Invalid option')
	})

	it('can’t move one on the board or put another next to it', async () => {
		const [closed, open] = [await add(1, 'closed'), await add(2)]
		expect(errorOf(await runTool(reorderStory, { projectId, storyId: closed, to: 'backlog_top' }, me))).toContain(
			'Reopen it first',
		)
		expect(errorOf(await runTool(reorderStory, { projectId, storyId: open, afterStoryId: closed }, me))).toContain('is closed')
	})

	it('see the count per state, and take a closed story to another project closed', async () => {
		const id = await add(1, 'closed')
		const Projects = z.object({
			projects: z.array(z.object({ id: z.string(), storiesByState: z.record(z.string(), z.number()) })),
		})
		const { projects } = Projects.parse(okOf(await runTool(listProjects, {}, me)))
		expect(projects.find(p => p.id === projectId)?.storiesByState).toEqual({ closed: 1 })
		const toProjectId = await newProject()
		const moved = okOf(await runTool(moveStory, { projectId, storyId: id, toProjectId }, me))
		expect(moved).toMatchObject({ state: 'closed', iteration: null, acceptedAt: null })
		expect(await createTrackerDb(prisma, toProjectId, { actor: agentActor(me) }).reopenStory(id)).toBe(true)
		expect((await row(id)).state).toBe('unscheduled')
	})
})

describe('files', () => {
	it('the JSON export keeps closed stories as they are', async () => {
		await add(1, 'closed', { iteration: 3 })
		const project = await prisma.project.findUniqueOrThrow({ where: { id: projectId }, select: EXPORT_PROJECT_SELECT })
		let text = ''
		for await (const piece of projectExportPieces(prisma, project)) text += piece
		expect(readProjectExport(JSON.parse(text)).stories[0]).toMatchObject({ state: 'closed', iteration: 3, position: 1 })
	})

	it('the CSV says closed, after everything else, and imports back closed', async () => {
		await add(1, 'closed')
		const waits = await add(2)
		await add(3, 'accepted')
		await add(4, 'unscheduled')
		await prisma.storyBlocker.create({ data: { projectId, storyId: waits, blockerId: `${projectId}-1` } })
		const project = await prisma.project.findUniqueOrThrow({
			where: { id: projectId },
			select: { name: true, ...CALENDAR_SELECT },
		})
		const calendar = projectCalendar(project)
		const csv = exportPivotalCsv(
			{ name: project.name, url: `http://localhost/tracker/${projectId}`, calendar },
			await loadExportStories(prisma, projectId),
		)
		const rows = parsePivotalCsv(csv)
		expect(rows.map(r => [r.id, r.state])).toEqual([
			['2', 'unstarted'],
			['4', 'unscheduled'],
			['3', 'accepted'],
			['1', 'closed'],
		])
		expect(rows[0].blockers).toEqual([{ text: '#1', resolved: true }])
		const { stories } = buildImportPlan(rows)
		const closed = stories.find(s => s.title === 'Story 1')
		expect(closed).toMatchObject({ state: 'closed', acceptedAt: null, position: 1 })
		// Still waits for it, which blocks nothing while it is closed
		expect(stories.find(s => s.title === 'Story 2')).toMatchObject({ blockedBy: [closed?.number], blockedReason: null })
		expect(placement({ state: 'closed', acceptedAt: null }, calendar, new Date())).toEqual({ iteration: null, acceptedAt: null })
	})
})

describe('deleting', () => {
	it('says so when the story is still there, and is fine with one that is already gone', async () => {
		const id = await add(1)
		const failing = countingClient(test.db, async sql => {
			if (/^DELETE FROM .*`Story` /.test(sql)) throw new Error('no database')
		})
		const send = async (where: AppLoadContext) => {
			const request = new Request(`http://localhost/tracker/${projectId}`, {
				method: 'POST',
				headers: { Cookie: cookie },
				body: jsonToFormData({ type: 'delete', storyId: id }),
			})
			return action({ request, params: { projectId }, context: where })
		}
		expect(await send(testContext(failing.db))).toMatchObject({
			init: { status: 500 },
			data: { error: 'The story was not deleted. Try again.' },
		})
		expect(failing.sent().some(sql => sql.startsWith('DELETE'))).toBe(true)
		expect((await row(id)).state).toBe('unstarted')

		for (let i = 0; i < 2; i++) expect((await send(context)).data).not.toHaveProperty('error')
		expect(await prisma.story.count({ where: { id } })).toBe(0)
	})
})
