import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import type { PrismaClient } from '@prisma/client'
import type { AppLoadContext } from 'react-router'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { z } from 'zod'
import { resetToolCallRateLimit } from '~/mcp/rateLimit'
import { buildMcpServer } from '~/mcp/registry'
import { getStory } from '~/mcp/tools/getStory'
import { listStories } from '~/mcp/tools/listStories'
import { myWork } from '~/mcp/tools/myWork'
import { nextStory } from '~/mcp/tools/nextStory'
import { reorderStory } from '~/mcp/tools/reorderStory'
import { updateStory } from '~/mcp/tools/updateStory'
import type { McpContext, McpToolDefinition } from '~/mcp/types'
import { action } from '~/routes/tracker.$projectId'
import { loader as burnupLoader } from '~/routes/tracker.$projectId_.burnup'
import { jsonToFormData } from '~/utils/deserialise'
import { moveStory } from '~/utils/move-story.server'
import { userActor } from '~/utils/story-events.server'
import { columnOfState, compareCurrentOrder, type BoardColumn } from '~/utils/story-position'
import type { StoryState } from '~/utils/tracker-db.server'
import { sealedMoves, UNDO_MAX, UndoStepSchema, type UndoStep } from '~/utils/undo'
import { buildPayloads, storySnapshots } from '~/webhooks/payload.server'
import { sessionCookie, testContext } from './context'
import { countingClient, createTestDb } from './d1'
import { mcpContext, okOf, runTool } from './mcp'

const DAY = 24 * 60 * 60 * 1000
const daysAgo = (days: number) => new Date(Date.now() - days * DAY)
const CHANGED = 'This story has changed since, so nothing was undone.'
const GONE = 'This story was deleted or moved to another project, so nothing was undone.'
const OPEN = ['unscheduled', 'unstarted', 'started', 'finished', 'delivered', 'rejected'] as const satisfies readonly StoryState[]

type Who = 'owner' | 'member' | 'viewer' | 'stranger'
let test: Awaited<ReturnType<typeof createTestDb>>
let prisma: PrismaClient
let context: AppLoadContext
let agent: McpContext
let projectId: string
const users = {} as Record<Who, { id: string; email: string; cookie: string }>

beforeAll(async () => {
	test = await createTestDb()
	prisma = test.prisma
	context = testContext(test.db)
	for (const who of ['owner', 'member', 'viewer', 'stranger'] as const) {
		const user = await prisma.user.create({ data: { email: `${who}@example.com`, password: 'x' } })
		users[who] = { ...user, cookie: await sessionCookie(context, user) }
	}
	agent = await mcpContext(prisma, users.owner)
})
afterAll(async () => {
	await prisma.$disconnect()
	await test.dispose()
})

// Three weeks old, so accepting moves a story from iteration 1 to a later one
const newProject = async () =>
	(
		await prisma.project.create({
			data: {
				name: 'Undoing',
				userId: users.owner.id,
				isPublic: true,
				nextStoryNumber: 100,
				createdAt: daysAgo(21),
				members: { create: (['owner', 'member', 'viewer'] as const).map(role => ({ userId: users[role].id, role })) },
			},
		})
	).id
beforeEach(async () => {
	projectId = await newProject()
	resetToolCallRateLimit()
})

/** A story as one in this state is stored, by number; numbers are their order. */
function stored(number: number, state: StoryState) {
	const isBegun = !['unscheduled', 'unstarted'].includes(state)
	return {
		projectId,
		number,
		title: `Story ${number}`,
		type: 'feature',
		state,
		points: 3,
		iteration: state === 'unscheduled' ? null : 1,
		position: number + 0.123456789,
		startedAt: isBegun ? daysAgo(9) : null,
		startedByKeyId: isBegun ? agent.user.apiKey.id : null,
		finishedAt: state === 'finished' || state === 'delivered' ? daysAgo(6) : null,
		acceptedAt: state === 'accepted' ? daysAgo(2) : null,
	}
}
const add = async (number: number, state: StoryState, fields: Record<string, unknown> = {}): Promise<string> =>
	(await prisma.story.create({ data: { ...stored(number, state), ...fields } })).id
const row = (id: string) => prisma.story.findUniqueOrThrow({ where: { id } })
const ownersOf = (storyId: string) => prisma.storyOwner.findMany({ where: { storyId }, orderBy: { createdAt: 'asc' } })
const commentsOn = async (storyId: string) => (await prisma.comment.findMany({ where: { storyId } })).map(c => c.content)
const historyOf = async (storyId: string) =>
	(await prisma.storyEvent.findMany({ where: { storyId }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] })).map(
		({ field, oldValue, newValue, actorUserId }) => ({ field, oldValue, newValue, actorUserId }),
	)
const Report = z.object({ bars: z.array(z.object({ iteration: z.number(), points: z.number() })) })
const velocityBars = async () => {
	const request = new Request(`http://localhost/tracker/${projectId}/burnup`, { headers: { Cookie: users.owner.cookie } })
	const answer: unknown = await (await burnupLoader({ request, params: { projectId }, context })).json()
	return Report.parse(answer).bars
}
const order = async () => {
	const rows = await prisma.story.findMany({
		where: { projectId },
		select: { id: true, number: true, position: true, state: true },
	})
	const inColumn = (column: BoardColumn) =>
		rows
			.map(r => ({ ...r, state: r.state as StoryState }))
			.filter(s => columnOfState(s.state) === column)
			.sort(compareCurrentOrder)
			.map(s => s.number)
	return { current: inColumn('current'), icebox: inColumn('icebox') }
}

const Answer = z.object({
	error: z.string().optional(),
	refused: z.string().nullable().optional(),
	undo: UndoStepSchema.optional(),
})
async function act(body: Record<string, unknown>, who: Who = 'owner', on = projectId, over = context) {
	const request = new Request(`http://localhost/tracker/${on}`, {
		method: 'POST',
		headers: { Cookie: users[who].cookie },
		body: jsonToFormData(body),
	})
	const result = await action({ request, params: { projectId: on }, context: over })
	return { status: result.init?.status ?? 200, ...Answer.parse(result.data) }
}
/** A change that must land and be undoable. */
async function change(body: Record<string, unknown>, who: Who = 'owner'): Promise<UndoStep> {
	const { undo, error } = await act(body, who)
	if (!undo) throw new Error(`nothing to undo: ${error ?? JSON.stringify(body)}`)
	return undo
}
const undo = ({ storyId, id }: Pick<UndoStep, 'storyId' | 'id'>, who: Who = 'owner') =>
	act({ type: 'undo', storyId, moveId: id }, who)
const drop = (storyId: string, from: string, column: string, above: string[], below: string[]) => ({
	type: 'reorder',
	storyId,
	from,
	column,
	above,
	below,
	at: 0,
})

/** Makes a change among neighbours in both lists, undoes it, and expects every trace of it but the history gone. */
async function expectUndone(storyId: string, body: Record<string, unknown>, { from, to }: { from: StoryState; to: StoryState }) {
	const before = { row: await row(storyId), owners: await ownersOf(storyId), order: await order() }
	const step = await change(body)
	expect(step).toMatchObject({ projectId, storyId, number: before.row.number, title: before.row.title, from, to })
	expect((await row(storyId)).state).toBe(to)
	expect(await undo(step)).toEqual({ status: 200, refused: null })
	expect(await row(storyId)).toEqual({ ...before.row, updatedAt: expect.any(Date) })
	expect(await ownersOf(storyId)).toEqual(before.owners)
	expect(await order()).toEqual(before.order)
}
async function among(state: StoryState): Promise<string> {
	// Half before it and half after, in one go: this runs for most tests here
	await prisma.story.createMany({ data: [...OPEN, ...OPEN].map((other, i) => stored(i < OPEN.length ? i + 1 : i + 2, other)) })
	return add(OPEN.length + 1, state)
}

describe('undoing puts a story back exactly', () => {
	it.each([
		['unscheduled', 'start', 'started'],
		['unstarted', 'start', 'started'],
		['started', 'finish', 'finished'],
		['finished', 'deliver', 'delivered'],
		['delivered', 'accept', 'accepted'],
		['delivered', 'reject', 'rejected'],
		['rejected', 'restart', 'started'],
	] as const)('after the button on a %s story: %s', async (from, button, to) => {
		const id = await among(from)
		await expectUndone(id, { type: 'transition', storyId: id, action: button }, { from, to })
	})

	const picks = [...OPEN, 'accepted' as const].flatMap(from =>
		[...OPEN, 'accepted' as const].filter(to => to !== from).map(to => ({ from, to })),
	)
	it.each(picks)('after the State picker, from $from to $to', async ({ from, to }) => {
		const id = await among(from)
		await expectUndone(id, { type: 'update', storyId: id, state: to }, { from, to })
	})

	it.each(OPEN)('after closing a %s story, keeping the comment', async from => {
		const id = await among(from)
		await expectUndone(id, { type: 'close', storyId: id, content: 'Not now' }, { from, to: 'closed' })
		expect(await commentsOn(id)).toEqual(['Not now'])
	})

	it.each([null, 1])('after reopening one closed with iteration %s', async iteration => {
		const id = await among('closed')
		await prisma.story.update({ where: { id }, data: { iteration, finishedAt: daysAgo(4) } })
		await expectUndone(id, { type: 'reopen', storyId: id }, { from: 'closed', to: 'unscheduled' })
	})

	it.each(OPEN)('after dragging a %s story within its list', async state => {
		const id = await among(state)
		const list = state === 'unscheduled' ? 'icebox' : 'current'
		const other = await prisma.story.findFirstOrThrow({ where: { projectId, state, number: { lt: 7 } } })
		await expectUndone(id, drop(id, list, list, [], [other.id]), { from: state, to: state })
	})

	it.each(OPEN.filter(s => s !== 'unscheduled'))('after dragging a %s story to the icebox', async from => {
		const id = await among(from)
		await expectUndone(id, drop(id, 'current', 'icebox', [], []), { from, to: 'unscheduled' })
	})

	it('after To backlog, or a drag out of the icebox', async () => {
		const id = await among('unscheduled')
		await expectUndone(id, drop(id, 'icebox', 'current', [], []), { from: 'unscheduled', to: 'unstarted' })
	})

	it('after a drop from a tab that sends the position it worked out', async () => {
		const id = await among('unstarted')
		const body = { type: 'reorder', storyId: id, column: 'current', order: 0.5 }
		await expectUndone(id, body, { from: 'unstarted', to: 'unstarted' })
	})

	it('after a revert in history changed the state', async () => {
		const id = await among('started')
		await change({ type: 'transition', storyId: id, action: 'finish' })
		const { id: eventId } = await prisma.storyEvent.findFirstOrThrow({ where: { storyId: id, field: 'state' } })
		await expectUndone(id, { type: 'revert', eventId }, { from: 'finished', to: 'started' })
	})

	it('between its old neighbours, though its own drop had to make room among them', async () => {
		const at = [1, 1.00000001, 1.00000002, 1.00000003, 1.00000004]
		const ids: string[] = []
		for (const [i, position] of at.entries()) ids.push(await add(i + 1, 'unstarted', { position }))
		const step = await change(drop(ids[3], 'current', 'current', [ids[0]], [ids[1], ids[2]]))
		expect((await order()).current).toEqual([1, 4, 2, 3, 5])
		expect((await undo(step)).refused).toBeNull()
		expect((await order()).current).toEqual([1, 2, 3, 4, 5])
	})

	it('without a key that was revoked meanwhile', async () => {
		const key = await prisma.apiKey.create({ data: { userId: users.owner.id, name: 'gone', keyHash: 'gone', prefix: 'lt' } })
		const id = await add(1, 'started', { startedByKeyId: key.id })
		const step = await change({ type: 'update', storyId: id, state: 'unstarted' })
		await prisma.apiKey.delete({ where: { id: key.id } })
		expect((await undo(step)).refused).toBeNull()
		expect(await row(id)).toMatchObject({ state: 'started', startedAt: expect.any(Date), startedByKeyId: null })
	})
})

describe('what an undo leaves alone', () => {
	it('keeps the comment of a reject, and edits made since', async () => {
		const id = await add(1, 'delivered')
		const step = await change({ type: 'transition', storyId: id, action: 'reject', reason: 'Wrong total' })
		await act({ type: 'update', storyId: id, title: 'Renamed', description: 'Say more', baseDescription: '' }, 'member')
		await act({ type: 'addOwner', storyId: id, userId: users.member.id })
		await runTool(updateStory, { projectId, storyId: id, points: 2 }, agent)
		expect((await undo(step)).refused).toBeNull()
		expect(await row(id)).toMatchObject({ state: 'delivered', title: 'Renamed', description: 'Say more', points: 2 })
		expect((await ownersOf(id)).map(o => o.userId)).toEqual([users.member.id])
		expect(await commentsOn(id)).toEqual(['Rejected: Wrong total'])
	})

	it('gives agents the reason of the reject that stands, never of one undone or of an earlier round', async () => {
		const id = await add(1, 'delivered')
		await prisma.storyOwner.create({ data: { storyId: id, userId: users.owner.id } })
		const reasons = async () => {
			const One = z.object({ id: z.literal(id), rejectionReason: z.string().nullable() })
			const inList = async (tool: McpToolDefinition, args: Record<string, unknown>) => {
				const { stories } = z.object({ stories: z.array(z.unknown()) }).parse(okOf(await runTool(tool, args, agent)))
				return stories.find(s => One.safeParse(s).success)
			}
			const told = [
				okOf(await runTool(getStory, { projectId, storyId: id }, agent)),
				await inList(listStories, { projectId }),
				await inList(myWork, {}),
				okOf(await runTool(nextStory, { projectId, start: false }, agent)).story,
			]
			return told.map(s => One.parse(s).rejectionReason)
		}
		const reject = (reason?: string) => change({ type: 'transition', storyId: id, action: 'reject', reason })
		const all = (reason: string | null) => [reason, reason, reason, reason]

		await undo(await reject('Wrong story, sorry'))
		await reject()
		expect(await reasons()).toEqual(all(null))

		await change({ type: 'update', storyId: id, state: 'delivered' })
		await reject('Wrong total')
		expect(await reasons()).toEqual(all('Wrong total'))
		// Back to the same reject, by an undo or a revert
		await undo(await change({ type: 'transition', storyId: id, action: 'restart' }))
		expect(await reasons()).toEqual(all('Wrong total'))
		await change({ type: 'transition', storyId: id, action: 'restart' })
		const restart = await prisma.storyEvent.findFirstOrThrow({
			where: { storyId: id, field: 'state', newValue: 'started' },
			orderBy: { createdAt: 'desc' },
		})
		await change({ type: 'revert', eventId: restart.id })
		expect(await reasons()).toEqual(all('Wrong total'))

		await change({ type: 'update', storyId: id, state: 'delivered' })
		await reject()
		expect(await reasons()).toEqual(all(null))
	})

	it('takes back the owner a start added, and no other', async () => {
		const [nobodys, theirs, readded] = [await add(1, 'unstarted'), await add(2, 'unstarted'), await add(3, 'unstarted')]
		await prisma.storyOwner.create({ data: { storyId: theirs, userId: users.member.id } })
		const start = (storyId: string) => change({ type: 'transition', storyId, action: 'start' })

		const first = await start(nobodys)
		expect((await ownersOf(nobodys)).map(o => o.userId)).toEqual([users.owner.id])
		await undo(first)
		expect(await ownersOf(nobodys)).toEqual([])

		const second = await start(theirs)
		await act({ type: 'addOwner', storyId: theirs, userId: users.owner.id })
		await undo(second)
		expect((await ownersOf(theirs)).map(o => o.userId)).toEqual([users.member.id, users.owner.id])

		const third = await start(readded)
		await act({ type: 'removeOwner', storyId: readded, userId: users.owner.id })
		await act({ type: 'addOwner', storyId: readded, userId: users.owner.id })
		await undo(third)
		expect((await ownersOf(readded)).map(o => o.userId)).toEqual([users.owner.id])
	})
})

describe('one after the other', () => {
	it('goes back through changes of one story, newest first', async () => {
		const id = await add(1, 'unstarted')
		await add(2, 'unscheduled')
		const seen = [await row(id)]
		const steps: UndoStep[] = []
		for (const button of ['start', 'finish', 'deliver', 'accept']) {
			steps.push(await change({ type: 'transition', storyId: id, action: button }))
			seen.push(await row(id))
		}
		seen.pop()
		for (const step of steps.reverse()) {
			expect((await undo(step)).refused).toBeNull()
			expect(await row(id)).toEqual({ ...seen.pop(), updatedAt: expect.any(Date) })
		}
		expect(await ownersOf(id)).toEqual([])
	})

	it('refuses an older one first, and the same one twice, changing nothing', async () => {
		const id = await add(1, 'started')
		const finish = await change({ type: 'transition', storyId: id, action: 'finish' })
		const deliver = await change({ type: 'transition', storyId: id, action: 'deliver' })
		expect((await undo(finish)).refused).toBe(CHANGED)
		expect((await row(id)).state).toBe('delivered')
		const both = await Promise.all([undo(deliver), undo(deliver)])
		expect(both.map(a => a.refused ?? 'undone').sort()).toEqual([CHANGED, 'undone'].sort())
		expect((await row(id)).state).toBe('finished')
	})

	it(`remembers the last ${UNDO_MAX}`, async () => {
		const id = await add(1, 'unstarted')
		const steps: UndoStep[] = []
		for (let i = 0; i <= UNDO_MAX; i++)
			steps.push(await change({ type: 'update', storyId: id, state: i % 2 ? 'unstarted' : 'started' }))
		for (const step of steps.slice(1).reverse()) expect((await undo(step)).refused).toBeNull()
		expect((await undo(steps[0])).refused).toBe(CHANGED)
		expect((await row(id)).state).toBe('started')
	})

	it('has nothing to undo after a save that changed no state or place', async () => {
		const id = await add(1, 'started')
		for (const body of [
			{ type: 'update', storyId: id, state: 'started' },
			{ type: 'update', storyId: id, title: 'New' },
			{ type: 'togglePriority', storyId: id },
			{ type: 'addComment', storyId: id, content: 'Hello' },
			{ type: 'reopen', storyId: id },
		])
			expect(await act(body), body.type).toEqual({ status: 200 })
	})
})

describe('undo after something else changed the story', () => {
	const meanwhile: Array<[string, (id: string) => Promise<unknown>]> = [
		['a teammate moved it on', id => act({ type: 'update', storyId: id, state: 'rejected' }, 'member')],
		[
			'a teammate changed it and changed it back',
			async id => {
				await act({ type: 'update', storyId: id, state: 'rejected' }, 'member')
				await act({ type: 'update', storyId: id, state: 'delivered' }, 'member')
			},
		],
		['the same person did, in another tab', id => act({ type: 'transition', storyId: id, action: 'accept' })],
		[
			'a teammate moved it in its list',
			async id => {
				const other = await add(50, 'delivered')
				await act(drop(id, 'current', 'current', [other], []), 'member')
			},
		],
		['an agent finished it', async id => okOf(await runTool(updateStory, { projectId, storyId: id, state: 'finished' }, agent))],
		[
			'an agent moved it in its list',
			async id => {
				const other = await add(50, 'delivered')
				okOf(await runTool(reorderStory, { projectId, storyId: id, afterStoryId: other }, agent))
			},
		],
	]
	it.each(meanwhile)('is refused when %s', async (_, happens) => {
		const id = await add(1, 'finished')
		const step = await change({ type: 'transition', storyId: id, action: 'deliver' })
		await happens(id)
		const now = await row(id)
		const history = await historyOf(id)
		expect(await undo(step)).toEqual({ status: 200, refused: CHANGED })
		expect(await row(id)).toEqual(now)
		expect(await historyOf(id)).toEqual(history)
	})

	it('works again once the other change is itself undone', async () => {
		const id = await add(1, 'finished')
		const mine = await change({ type: 'transition', storyId: id, action: 'deliver' })
		const theirs = await change({ type: 'transition', storyId: id, action: 'accept' }, 'member')
		expect((await undo(mine)).refused).toBe(CHANGED)
		expect((await undo(theirs, 'member')).refused).toBeNull()
		expect((await undo(mine)).refused).toBeNull()
		expect((await row(id)).state).toBe('finished')
	})

	it('still works when others moved around it', async () => {
		const [a, b, c] = [await add(1, 'unstarted'), await add(2, 'unstarted'), await add(3, 'unstarted')]
		const step = await change(drop(b, 'current', 'current', [c], []))
		okOf(await runTool(reorderStory, { projectId, storyId: a, to: 'backlog_bottom' }, agent))
		await undo(step)
		expect((await order()).current).toEqual([2, 3, 1])
	})

	it('is refused when making room at its old place has moved its neighbours past it', async () => {
		const at = [1, 1.00000002, 1.00000004, 1.00000006, 1.00000008, 1.0000001, 9]
		const ids: string[] = []
		for (const [i, position] of at.entries()) ids.push(await add(i + 1, 'unstarted', { position }))
		const step = await change(drop(ids[5], 'current', 'current', [ids[6]], []))
		const last = await change(drop(ids[6], 'current', 'current', [ids[0]], [ids[1], ids[2]]))
		const now = { row: await row(ids[5]), order: await order() }
		expect(now.order.current).toEqual([1, 7, 2, 3, 4, 5, 6])
		expect((await undo(step)).refused).toBe(CHANGED)
		expect({ row: await row(ids[5]), order: await order() }).toEqual(now)
		// The drop that made the room still knows its own place
		expect((await undo(last)).refused).toBeNull()
		expect((await order()).current).toEqual([1, 2, 3, 4, 5, 7, 6])
	})

	it('is refused for one deleted or moved to another project, and back again', async () => {
		const [deleted, moved] = [await add(1, 'delivered'), await add(2, 'delivered')]
		const accept = (storyId: string) => change({ type: 'transition', storyId, action: 'accept' })
		const steps = [await accept(deleted), await accept(moved)]
		await act({ type: 'delete', storyId: deleted })
		const other = await newProject()
		await moveStory(prisma, moved, projectId, other, userActor(users.owner))
		for (const step of steps) expect((await undo(step)).refused).toBe(GONE)
		expect((await act({ type: 'undo', storyId: moved, moveId: steps[1].id }, 'owner', other)).refused).toBe(CHANGED)
		await moveStory(prisma, moved, other, projectId, userActor(users.owner))
		expect((await undo(steps[1])).refused).toBe(CHANGED)
		expect((await row(moved)).state).toBe('accepted')
	})

	it('is refused when the other change lands between its check and its write', async () => {
		const id = await add(1, 'finished')
		const step = await change({ type: 'transition', storyId: id, action: 'deliver' })
		let raced = false
		const late = countingClient(test.db, async sql => {
			if (raced || !/^UPDATE `main`.`Story`/.test(sql)) return
			raced = true
			await act({ type: 'transition', storyId: id, action: 'accept' }, 'member')
		})
		const answer = await act({ type: 'undo', storyId: id, moveId: step.id }, 'owner', projectId, testContext(late.db))
		expect(raced).toBe(true)
		expect(answer.refused).toBe(CHANGED)
		expect((await row(id)).state).toBe('accepted')
	})

	it('undoes to what the change really replaced, when that itself had just changed', async () => {
		const id = await add(1, 'started')
		let raced = false
		const late = countingClient(test.db, async sql => {
			if (raced || !/^UPDATE `main`.`Story`/.test(sql)) return
			raced = true
			await act({ type: 'transition', storyId: id, action: 'finish' }, 'member')
		})
		const body = { type: 'update', storyId: id, state: 'accepted' }
		const { undo: step } = await act(body, 'owner', projectId, testContext(late.db))
		if (!step) throw new Error('nothing to undo')
		expect(step.from).toBe('finished')
		await undo(step)
		expect(await row(id)).toMatchObject({ state: 'finished', finishedAt: expect.any(Date), acceptedAt: null })
	})
})

describe('a story others keep changing', () => {
	it('stays as it is, and tells an agent and the board to try again', async () => {
		const id = await add(1, 'started')
		const crowded = countingClient(test.db, async sql => {
			if (/^UPDATE `main`.`Story`/.test(sql)) await prisma.story.update({ where: { id }, data: { recentMoves: sealedMoves() } })
		})
		const [ours, theirs] = InMemoryTransport.createLinkedPair()
		const client = new Client({ name: 'test', version: '1' })
		await Promise.all([buildMcpServer({ ...agent, prisma: crowded.client }).connect(ours), client.connect(theirs)])
		const answer = await client.callTool({ name: 'update_story', arguments: { projectId, storyId: id, state: 'finished' } })
		await client.close()
		const text = 'Someone else is changing this story. Try again.'
		expect(answer).toMatchObject({ isError: true, content: [{ type: 'text', text }] })
		const body = { type: 'transition', storyId: id, action: 'finish' }
		expect(await act(body, 'owner', projectId, testContext(crowded.db))).toEqual({ status: 500, error: text })
		expect((await row(id)).state).toBe('started')
	})
})

describe('who may undo', () => {
	it('is whoever made the change, while they may still make it', async () => {
		const id = await add(1, 'delivered')
		const step = await change({ type: 'transition', storyId: id, action: 'accept' }, 'member')
		for (const who of ['viewer', 'stranger'] as const) expect((await undo(step, who)).status, who).toBe(403)
		expect((await undo(step, 'owner')).refused).toBe(CHANGED)
		await prisma.projectMember.updateMany({ where: { projectId, userId: users.member.id }, data: { role: 'viewer' } })
		expect((await undo(step, 'member')).status).toBe(403)
		await prisma.project.update({ where: { id: projectId }, data: { isPublic: false } })
		expect((await undo(step, 'stranger')).status).toBe(404)
		expect((await row(id)).state).toBe('accepted')
	})

	it('takes only the name of the change, never the values', async () => {
		const id = await add(1, 'delivered')
		const step = await change({ type: 'transition', storyId: id, action: 'accept' })
		const forged = { type: 'undo', storyId: id, moveId: step.id, state: 'closed', before: { state: 'closed' }, position: 99 }
		expect((await act(forged)).refused).toBeNull()
		expect(await row(id)).toMatchObject({ state: 'delivered', position: 1.123456789 })
		expect((await undo({ storyId: id, id: 'made-up' })).refused).toBe(CHANGED)
	})
})

describe('what others see of an undo', () => {
	const by = (who: Who) => ({ actorUserId: users[who].id })

	it('is a plain un-accept in history and webhooks, and velocity stops counting it', async () => {
		const id = await add(1, 'delivered')
		const step = await change({ type: 'transition', storyId: id, action: 'accept' })
		expect((await velocityBars()).at(-1)?.points).toBe(3)
		// Webhooks wait on the request's own context
		const request = testContext(test.db)
		await act({ type: 'undo', storyId: id, moveId: step.id }, 'owner', projectId, request)
		expect(await historyOf(id)).toEqual([
			{ field: 'state', oldValue: 'delivered', newValue: 'accepted', ...by('owner') },
			{ field: 'state', oldValue: 'accepted', newValue: 'delivered', ...by('owner') },
		])
		expect(await velocityBars()).toEqual([])
		const project = { id: projectId, name: 'Undoing', estimateBugsAndChores: false }
		const snapshots = await storySnapshots(prisma, projectId, [id])
		expect(buildPayloads(request.webhookEvents, project, snapshots, new Map(), 'https://t.example')).toMatchObject([
			{
				event: 'story.state_changed',
				story: { number: 1, state: 'delivered' },
				changes: [{ field: 'state', from: 'accepted', to: 'delivered' }],
			},
		])
		expect([...request.liveChanges]).toEqual([projectId])
	})

	it('counts in the iteration it was accepted in again, even one from before stories kept that date', async () => {
		const id = await add(1, 'accepted', { acceptedAt: null, updatedAt: daysAgo(15) })
		const before = await velocityBars()
		expect(before.filter(bar => bar.points > 0)).toHaveLength(1)
		expect(before.at(-1)?.points).toBe(0)
		const step = await change({ type: 'update', storyId: id, state: 'delivered' })
		expect(await velocityBars()).toEqual([])
		await undo(step)
		expect(await velocityBars()).toEqual(before)
	})

	it('names the owner it took back', async () => {
		const id = await add(1, 'unstarted')
		await undo(await change({ type: 'transition', storyId: id, action: 'start' }, 'member'), 'member')
		expect((await historyOf(id)).slice(2)).toEqual(
			expect.arrayContaining([
				{ field: 'state', oldValue: 'started', newValue: 'unstarted', ...by('member') },
				{ field: 'owner', oldValue: users.member.email, newValue: null, ...by('member') },
			]),
		)
	})

	it('folds a move undone at once into nothing, and records one undone after other changes', async () => {
		const [a, b, c] = [await add(1, 'unstarted'), await add(2, 'unstarted'), await add(3, 'unstarted')]
		await undo(await change(drop(a, 'current', 'current', [c, b], [])))
		expect(await historyOf(a)).toEqual([])

		const step = await change(drop(a, 'current', 'current', [c, b], []))
		await act({ type: 'update', storyId: a, title: 'Renamed' })
		await undo(step)
		expect((await historyOf(a)).map(e => e.field)).toEqual(['position', 'title', 'position'])
		expect((await historyOf(a)).at(-1)).toMatchObject({ newValue: expect.stringContaining('"move":"up"'), ...by('owner') })
	})
})
