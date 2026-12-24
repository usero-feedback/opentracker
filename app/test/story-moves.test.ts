import type { PrismaClient } from '@prisma/client'
import type { AppLoadContext } from 'react-router'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { describeChange } from '~/components/tracker/history-text'
import { getStory } from '~/mcp/tools/getStory'
import { moveStory } from '~/mcp/tools/moveStory'
import { reorderStory } from '~/mcp/tools/reorderStory'
import { updateStory } from '~/mcp/tools/updateStory'
import type { McpContext } from '~/mcp/types'
import { action } from '~/routes/tracker.$projectId'
import { loader as historyLoader } from '~/routes/tracker.$projectId_.history'
import { jsonToFormData } from '~/utils/deserialise'
import { placeAt, placeStory } from '~/utils/place-story.server'
import { EVENT_ROWS_PER_INSERT, splitEvery } from '~/utils/pivotal-import/chunks'
import { EXPORT_PROJECT_SELECT, projectExportPieces } from '~/utils/project-export/export.server'
import { readProjectExport } from '~/utils/project-export/format'
import { userActor } from '~/utils/story-events.server'
import { MOVE_FOLD_MS } from '~/utils/story-moves'
import { createTrackerDb } from '~/utils/tracker-db.server'
import { queueWebhooksThrough, type QueuedEvent } from '~/webhooks/queue.server'
import { sessionCookie, testContext } from './context'
import { countingClient, createTestDb } from './d1'
import { mcpContext, okOf, runTool } from './mcp'

vi.mock('@aws-sdk/client-ses', () => ({ SESClient: class {}, SendEmailCommand: class {} }))

let test: Awaited<ReturnType<typeof createTestDb>>
let prisma: PrismaClient
let context: AppLoadContext
let agent: McpContext
let owner = { id: '', email: '' }
let member = { id: '', email: '' }
const cookies = { owner: '', member: '' }

beforeAll(async () => {
	test = await createTestDb()
	prisma = test.prisma
	context = testContext(test.db)
	owner = await prisma.user.create({ data: { email: 'olive@example.com', password: 'x' } })
	member = await prisma.user.create({ data: { email: 'milo@example.com', password: 'x' } })
	cookies.owner = await sessionCookie(context, owner)
	cookies.member = await sessionCookie(context, member)
	agent = await mcpContext(prisma, owner, 'Claude Code')
})

afterEach(() => vi.restoreAllMocks())

afterAll(async () => {
	await prisma.$disconnect()
	await test.dispose()
})

const Entries = z.object({
	entries: z.array(
		z.object({
			id: z.string(),
			field: z.string(),
			oldValue: z.string().nullable(),
			newValue: z.string().nullable(),
			actor: z.string(),
			revertible: z.boolean(),
		}),
	),
})

type Seed = [title: string, state?: string, position?: number]

/** A public project with these stories, numbered from 1; the last letters of an id are the title. */
async function board(...seeds: Seed[]) {
	const { id: projectId } = await prisma.project.create({
		data: {
			name: 'Moves',
			isPublic: true,
			userId: owner.id,
			members: {
				create: [
					{ userId: owner.id, role: 'owner' },
					{ userId: member.id, role: 'member' },
				],
			},
		},
	})
	const idOf = (title: string) => `${projectId}-${title}`
	await prisma.story.createMany({
		data: seeds.map(([title, state = 'unstarted', position], i) => ({
			id: idOf(title),
			projectId,
			number: i + 1,
			title,
			type: 'chore',
			state,
			iteration: state === 'unscheduled' ? null : 1,
			position: position ?? i,
		})),
	})
	const act = async (body: Record<string, unknown>, who: keyof typeof cookies = 'owner') => {
		const request = new Request(`http://localhost/tracker/${projectId}`, {
			method: 'POST',
			headers: { Cookie: cookies[who] },
			body: jsonToFormData(body),
		})
		return action({ request, params: { projectId }, context })
	}
	/** Dragged on the board, to between these. */
	const drag = async (title: string, above: string, below: string, who: keyof typeof cookies = 'owner') => {
		const spot = { above: [...above].map(idOf), below: [...below].map(idOf), at: 0 }
		const result = await act({ type: 'reorder', storyId: idOf(title), from: 'current', column: 'current', ...spot }, who)
		expect(result.data).toMatchObject({ success: true })
	}
	const agentMove = async (title: string, place: Record<string, unknown>) =>
		okOf(await runTool(reorderStory, { projectId, storyId: idOf(title), ...place }, agent))
	const history = async (title: string, who: keyof typeof cookies | null = 'owner', query = '&moves=1') => {
		const request = new Request(`http://localhost/tracker/${projectId}/history?story=${idOf(title)}${query}`, {
			headers: who ? { Cookie: cookies[who] } : undefined,
		})
		const answer: unknown = await historyLoader({ request, params: { projectId }, context })
		return Entries.parse(z.object({ data: z.unknown() }).parse(answer).data).entries
	}
	/** The history lines as the open card shows them. */
	const lines = async (title: string, who: keyof typeof cookies | null = 'owner') =>
		(await history(title, who)).map(e => `${e.actor} ${describeChange({ ...e, field: 'position' }).text}`)
	const rows = () => prisma.storyEvent.findMany({ where: { projectId }, orderBy: { createdAt: 'asc' } })
	return { projectId, idOf, act, drag, agentMove, history, lines, rows }
}

describe('a move in history', () => {
	it('is one row on the moved story: who, up or down, and next to which story', async () => {
		const { drag, agentMove, history, lines, rows } = await board(['a'], ['b'], ['c'], ['d'])
		await drag('d', 'a', 'bc')
		expect(await lines('d')).toEqual(['You moved this up, above TR-2 b'])
		expect(await lines('d', 'member')).toEqual(['olive moved this up, above TR-2 b'])
		expect(await history('d')).toMatchObject([{ oldValue: 'below TR-3 c', newValue: 'up, above TR-2 b', revertible: false }])
		await agentMove('a', { to: 'backlog_bottom' })
		expect(await lines('a')).toEqual(['Claude Code moved this down, below TR-3 c'])
		expect(await history('a')).toMatchObject([{ oldValue: 'above TR-4 d' }])
		expect(await rows()).toHaveLength(2)
	})

	it('leaves no row for a drop that changes nothing, nor on stories pushed down to make room', async () => {
		const { drag, agentMove, lines, rows } = await board(['a'], ['b', 'unstarted', 1], ['c', 'unstarted', 1], ['x'])
		await drag('b', 'a', 'c')
		await agentMove('a', { to: 'backlog_top' })
		expect(await rows()).toEqual([])
		const before = await prisma.story.findMany({ where: { title: 'c' }, select: { id: true, position: true } })
		await drag('x', 'ba', 'c')
		const after = await prisma.story.findMany({ where: { title: 'c' }, select: { id: true, position: true } })
		expect(after).not.toEqual(before)
		expect(await rows()).toHaveLength(1)
		expect(await lines('x')).toEqual(['You moved this up, above TR-3 c'])
	})

	it('is not added to a state change that places the story, between icebox and backlog included', async () => {
		const { act, agentMove, idOf, rows } = await board(['a'], ['b'], ['c'], ['i', 'unscheduled'])
		await agentMove('i', { beforeStoryId: idOf('b') })
		await agentMove('c', { to: 'icebox_top' })
		await act({ type: 'transition', storyId: idOf('b'), action: 'start' })
		const events = await rows()
		expect(events.filter(e => e.field === 'position')).toEqual([])
		expect(events.filter(e => e.field === 'state')).toHaveLength(3)
	})

	it('survives the neighbour being renamed or deleted, with the title it had', async () => {
		const { drag, idOf, lines } = await board(['a'], ['b'], ['c'])
		await drag('c', '', 'ab')
		await prisma.story.delete({ where: { id: idOf('a') } })
		expect(await lines('c')).toEqual(['You moved this up, above TR-1 a'])
	})

	it('cannot be reverted', async () => {
		const { act, drag, history } = await board(['a'], ['b'])
		await drag('b', '', 'a')
		const [move] = await history('b')
		const answer = await act({ type: 'revert', eventId: move.id })
		expect(answer.init?.status).toBe(409)
	})
})

describe('a run of moves', () => {
	it('is one row from where it started to where it ended', async () => {
		const { drag, history, rows } = await board(['a'], ['b'], ['c'], ['d'], ['e'])
		await drag('e', 'abc', 'd')
		await drag('e', 'ab', 'cd')
		await drag('e', '', 'abcd')
		expect(await history('e')).toMatchObject([{ oldValue: 'below TR-4 d', newValue: 'up, above TR-1 a' }])
		expect(await rows()).toHaveLength(1)
	})

	it('turns round when it ends on the other side of where it started', async () => {
		const { drag, history } = await board(['a'], ['b'], ['c'])
		await drag('b', '', 'ac')
		await drag('b', 'ca', '')
		expect(await history('b')).toMatchObject([{ oldValue: 'below TR-1 a', newValue: 'down, below TR-3 c' }])
	})

	it('leaves nothing when it ends where it began, even if other stories moved around it', async () => {
		const { drag, agentMove, rows, idOf } = await board(['a'], ['b'], ['c'], ['d'], ['e'])
		await drag('b', 'acde', '')
		expect(await rows()).toHaveLength(1)
		await agentMove('e', { beforeStoryId: idOf('a') })
		await drag('b', 'ae', 'cd')
		expect((await rows()).filter(e => e.storyId === idOf('b'))).toEqual([])
	})

	it('keeps the way it went when a story it started next to has left the list', async () => {
		const { act, drag, lines, idOf } = await board(['a'], ['b'], ['x'], ['c'])
		await drag('x', 'cba', '')
		await act({ type: 'transition', storyId: idOf('b'), action: 'start' })
		await drag('x', '', 'ac')
		expect(await lines('x')).toEqual(['You moved this up, above TR-1 a'])
		// Back between where b was and c is where it began
		await drag('x', 'a', 'c')
		expect(await lines('x')).toEqual([])
	})

	it('ends when someone else moves it, when anything else changes, or when it began too long ago', async () => {
		const { act, drag, agentMove, idOf, lines, history, rows } = await board(['a'], ['b'], ['c'], ['d'], ['e'])
		await drag('e', 'abc', 'd')
		await drag('e', 'ab', 'cd', 'member')
		await agentMove('e', { beforeStoryId: idOf('b') })
		expect(await lines('e')).toEqual([
			'Claude Code moved this up, above TR-2 b',
			'milo moved this up, above TR-3 c',
			'You moved this up, above TR-4 d',
		])
		await act({ type: 'togglePriority', storyId: idOf('e') })
		await agentMove('e', { to: 'backlog_top' })
		expect((await history('e')).map(e => e.field)).toEqual(['position', 'priority', 'position', 'position', 'position'])

		const old = new Date(Date.now() - MOVE_FOLD_MS - 1000)
		await drag('a', 'eb', 'cd')
		await prisma.storyEvent.updateMany({ where: { storyId: idOf('a') }, data: { createdAt: old } })
		await drag('a', 'ebc', 'd')
		expect(await lines('a')).toEqual(['You moved this down, below TR-3 c', 'You moved this down, below TR-2 b'])
		expect((await rows()).filter(e => e.storyId === idOf('a'))).toHaveLength(2)
	})

	it('is not shared by a person and their own agent', async () => {
		const { drag, agentMove, lines } = await board(['a'], ['b'], ['c'])
		await drag('c', 'a', 'b')
		await agentMove('c', { to: 'backlog_top' })
		expect(await lines('c')).toEqual(['Claude Code moved this up, above TR-1 a', 'You moved this up, above TR-2 b'])
	})

	it('gets a row of its own when another move was folded in as it was being saved', async () => {
		const { projectId, idOf, drag, lines } = await board(['a'], ['b'], ['c'], ['d'])
		await drag('d', 'ab', 'c')
		let raced = false
		const { client } = countingClient(test.db, async sql => {
			if (raced || !/^UPDATE .*StoryEvent/.test(sql)) return
			raced = true
			await drag('d', 'a', 'bc')
		})
		const db = createTrackerDb(client, projectId, { actor: userActor(owner) })
		await placeStory(client, db, projectId, idOf('d'), { placement: 'top', column: 'current' })
		expect(raced).toBe(true)
		expect(await lines('d')).toEqual(['You moved this up, above TR-1 a', 'You moved this up, above TR-2 b'])
	})

	it('puts both through when two are saved at once, in one row or two, and leaves the rest of the list alone', async () => {
		const { idOf, agentMove, rows } = await board(['a'], ['b'], ['c'], ['d'], ['e'])
		await agentMove('e', { beforeStoryId: idOf('d') })
		await Promise.all([agentMove('e', { beforeStoryId: idOf('b') }), agentMove('e', { beforeStoryId: idOf('c') })])
		const moves = await rows()
		expect(moves.length).toBeGreaterThan(0)
		expect(moves.length).toBeLessThanOrEqual(2)
		const order = await prisma.story.findMany({ where: { id: { startsWith: idOf('') } }, orderBy: { position: 'asc' } })
		expect(order.map(s => s.title).filter(t => t !== 'e')).toEqual(['a', 'b', 'c', 'd'])
	})
})

describe('recording a move', () => {
	it('never makes the move fail', async () => {
		const { projectId, idOf, rows } = await board(['a'], ['b'], ['c'])
		const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
		const { client } = countingClient(test.db, async sql => {
			if (sql.includes('StoryEvent')) throw new Error('D1 is overloaded')
		})
		const db = createTrackerDb(client, projectId, { actor: userActor(owner) })
		const placed = await placeStory(client, db, projectId, idOf('c'), { placement: 'top', column: 'current' })
		expect(placed).toMatchObject({ ok: true, above: null, below: idOf('a') })
		expect(await rows()).toEqual([])
		expect(logged).toHaveBeenCalled()
	})

	it.each([3, 300])('comes after the move is saved: four more queries for a row, three to fold, among %i stories', async size => {
		const titles = Array.from({ length: size }, (_, i): Seed => [`s${i}`])
		const { projectId, idOf } = await board(...titles)
		const { client, sent, reset } = countingClient(test.db)
		const place = async (record: boolean, before: number) => {
			reset()
			const db = createTrackerDb(client, projectId, { actor: userActor(owner), record })
			await placeStory(client, db, projectId, idOf('s2'), { placement: 'before', storyId: idOf(`s${before}`) })
			return sent()
		}
		const back = () => prisma.story.update({ where: { id: idOf('s2') }, data: { position: 2 } })
		// Its first move reads `"recentMoves" IS NULL` where every later one has a value
		await place(false, 1)
		await back()
		const bare = await place(false, 1)
		await place(false, 0)
		await back()
		const added = await place(true, 1)
		const folded = await place(true, 0)
		expect(added.slice(0, bare.length)).toEqual(bare)
		expect(folded.slice(0, bare.length)).toEqual(bare)
		expect([added.length - bare.length, folded.length - bare.length]).toEqual([4, 3])
	})

	it('never makes a move from an older tab fail either, when the board cannot be read first', async () => {
		const { projectId, idOf, rows } = await board(['a'], ['b'])
		const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
		let reads = 0
		const { client } = countingClient(test.db, async () => {
			if (reads++ === 0) throw new Error('D1 is overloaded')
		})
		const db = createTrackerDb(client, projectId, { actor: userActor(owner) })
		expect(await placeAt(client, db, projectId, idOf('b'), -1, 'current')).toMatchObject({ ok: true })
		expect((await prisma.story.findUniqueOrThrow({ where: { id: idOf('b') } })).position).toBe(-1)
		expect(await rows()).toEqual([])
		expect(logged).toHaveBeenCalled()
	})

	it('starts where the first save found the story when the others shift while it is saved', async () => {
		const { projectId, idOf, history } = await board(['a'], ['b'], ['c'], ['x', 'unstarted', -1])
		const db = createTrackerDb(prisma, projectId, { actor: userActor(owner) })
		let shifted = false
		const slow = {
			...db,
			async reorderStory(...args: Parameters<typeof db.reorderStory>) {
				if (!shifted) {
					shifted = true
					await prisma.story.update({ where: { id: idOf('c') }, data: { position: 9 } })
					await prisma.story.update({ where: { id: idOf('b') }, data: { position: 8 } })
				}
				return db.reorderStory(...args)
			},
		}
		const spot = { above: [idOf('b'), idOf('a')], below: [idOf('c')], at: 1.5 }
		await placeStory(prisma, slow, projectId, idOf('x'), { placement: 'spot', from: 'current', column: 'current', ...spot })
		expect(await history('x')).toMatchObject([{ oldValue: 'above TR-1 a', newValue: 'down, below TR-2 b' }])
	})
})

describe('who sees a move', () => {
	it("shows visitors the role and the neighbour's number, never a name or a title", async () => {
		const { drag, agentMove, history, idOf, lines } = await board(['a'], ['b'], ['c'])
		await prisma.story.update({ where: { id: idOf('a') }, data: { title: 'Secret one' } })
		await agentMove('c', { to: 'backlog_top' })
		await drag('b', 'c', 'a', 'member')
		await prisma.story.update({ where: { id: idOf('a') }, data: { title: 'Public one' } })
		expect(await lines('c', null)).toEqual(['Agent moved this up, above TR-1'])
		expect(await lines('b', null)).toEqual(['Member moved this up, above TR-1'])
		const seen = JSON.stringify([await history('c', null), await history('b', null)])
		for (const hidden of ['Secret', 'Claude', 'milo', '@']) expect(seen).not.toContain(hidden)
		expect(await lines('c')).toEqual(['Claude Code moved this up, above TR-1 Secret one'])
	})

	it('leaves the titles behind when the story moves to another project', async () => {
		const { projectId, idOf, drag } = await board(['Secret'], ['b'], ['c'])
		await drag('c', '', 'b')
		const { id: toProjectId } = await prisma.project.create({
			data: { name: 'Elsewhere', userId: owner.id, members: { create: { userId: owner.id, role: 'owner' } } },
		})
		okOf(await runTool(moveStory, { projectId, storyId: idOf('c'), toProjectId }, agent))
		const stored = await prisma.storyEvent.findMany({ where: { storyId: idOf('c') } })
		expect(JSON.stringify(stored)).not.toMatch(/Secret|"number"/)
		const moved = okOf(await runTool(getStory, { projectId: toProjectId, storyId: idOf('c') }, agent))
		expect(moved.history).toContainEqual(
			expect.objectContaining({ field: 'position', actor: 'olive', oldValue: null, newValue: 'up' }),
		)
	})

	const elsewhere = () =>
		prisma.project.create({
			data: { name: 'Elsewhere', userId: owner.id, members: { create: { userId: owner.id, role: 'owner' } } },
		})

	it('leaves the titles behind also when the row is saved just after the story has gone', async () => {
		const { projectId, idOf } = await board(['Secret'], ['b'])
		const { id: toProjectId } = await elsewhere()
		let raced = false
		const { client } = countingClient(test.db, async sql => {
			if (raced || !/^INSERT .*StoryEvent/.test(sql)) return
			raced = true
			okOf(await runTool(moveStory, { projectId, storyId: idOf('b'), toProjectId }, agent))
		})
		const db = createTrackerDb(client, projectId, { actor: userActor(owner) })
		await placeStory(client, db, projectId, idOf('b'), { placement: 'top', column: 'current' })
		expect(raced).toBe(true)
		const stored = await prisma.storyEvent.findMany({ where: { storyId: idOf('b') } })
		expect(stored.map(e => e.field)).toContain('project')
		expect(JSON.stringify(stored)).not.toContain('Secret')
	})

	it('has the moved story complete before its titles are cleaned up, in case that fails', async () => {
		const { projectId, idOf } = await board(['a'], ['w', 'started'])
		const { id: toProjectId } = await elsewhere()
		const { client } = countingClient(test.db, async sql => {
			if (/^UPDATE .*StoryEvent.*LIKE/.test(sql)) throw new Error('D1 is overloaded')
		})
		const failing = runTool(moveStory, { projectId, storyId: idOf('w'), toProjectId }, { ...agent, prisma: client })
		await expect(failing).rejects.toThrow('overloaded')
		expect(await prisma.story.findUniqueOrThrow({ where: { id: idOf('w') } })).toMatchObject({
			projectId: toProjectId,
			state: 'started',
		})
		const stored = await prisma.storyEvent.findMany({ where: { storyId: idOf('w') } })
		expect(stored).toMatchObject([{ field: 'project', projectId: toProjectId }])
	})

	it('never pushes other changes out of get_story: the newest 20 of those, and 5 moves among them in time order', async () => {
		const { projectId, idOf } = await board(['a'])
		const at = (minute: number) => new Date(Date.UTC(2026, 11, 1, 0, minute))
		await prisma.storyEvent.createMany({
			data: Array.from({ length: 60 }, (_, i) => ({
				storyId: idOf('a'),
				projectId,
				actorLabel: 'x',
				field: i % 2 === 1 || i >= 50 ? 'position' : 'title',
				newValue: String(i),
				createdAt: at(i),
			})),
		})
		await prisma.storyEvent.updateMany({ where: { storyId: idOf('a'), newValue: '48' }, data: { createdAt: at(57) } })
		const story = okOf(await runTool(getStory, { projectId, storyId: idOf('a') }, agent))
		const history = z.array(z.object({ field: z.string(), at: z.string() })).parse(story.history)
		expect(history.filter(e => e.field === 'title')).toHaveLength(20)
		expect(history.filter(e => e.field === 'position')).toHaveLength(5)
		expect(history.map(e => e.at)).toEqual(
			history
				.map(e => e.at)
				.sort()
				.reverse(),
		)
		expect(history.findIndex(e => e.field === 'title')).toBeGreaterThan(0)
		expect(history.findIndex(e => e.field === 'title')).toBeLessThan(4)
	})

	it('cuts a long title short on the board, and gives agents all that was kept of it', async () => {
		const { projectId, drag, history, idOf } = await board(['a'], ['b'])
		const title = `Work out the shipping cost again when the country changes ${'at checkout '.repeat(5)}`
		await prisma.story.update({ where: { id: idOf('a') }, data: { title } })
		await drag('b', '', 'a')
		const cut = 'TR-1 Work out the shipping cost again when…'
		expect(await history('b')).toMatchObject([{ oldValue: `below ${cut}`, newValue: `up, above ${cut}` }])
		const story = okOf(await runTool(getStory, { projectId, storyId: idOf('b') }, agent))
		expect(story.history).toMatchObject([{ newValue: `up, above #1 ${title.slice(0, 100)}` }])
	})

	it('gives agents the same words in get_story, with # before a number, and leaves moves out of the activity feed and webhooks', async () => {
		const { projectId, idOf } = await board(['a'], ['b'])
		const { client } = countingClient(test.db)
		const queue: QueuedEvent[] = []
		queueWebhooksThrough(client, queue)
		const ctx = { ...agent, prisma: client }
		okOf(await runTool(reorderStory, { projectId, storyId: idOf('b'), to: 'backlog_top' }, ctx))
		expect(queue).toEqual([])
		okOf(await runTool(updateStory, { projectId, storyId: idOf('b'), title: 'bee' }, ctx))
		expect(queue).toHaveLength(1)
		const { history } = okOf(await runTool(getStory, { projectId, storyId: idOf('b') }, agent))
		expect(history).toMatchObject([
			{ field: 'title' },
			{ field: 'position', actor: 'Claude Code', actorType: 'apiKey', oldValue: 'below #1 a', newValue: 'up, above #1 a' },
		])
		expect((await createTrackerDb(prisma, projectId).getActivity(10)).map(e => e.field)).toEqual(['title'])
	})

	it('goes into a full export that reads back', async () => {
		const { projectId, drag } = await board(['a'], ['b'])
		await drag('b', '', 'a')
		const project = await prisma.project.findUniqueOrThrow({ where: { id: projectId }, select: EXPORT_PROJECT_SELECT })
		let text = ''
		for await (const piece of projectExportPieces(prisma, project)) text += piece
		const file = readProjectExport(JSON.parse(text))
		expect(file.stories[1].history).toMatchObject([{ field: 'position', actor: 'olive@example.com' }])
	})
})

describe('a very long run of moves', () => {
	it('exports to a file that imports, without its oldest moves but with every other change', async () => {
		const { projectId, idOf } = await board(['a'])
		const value = (i: number) => (i % 100 === 0 ? 'title' : 'position')
		const rows = Array.from({ length: 6200 }, (_, i) => ({
			id: `${projectId}-e${String(i).padStart(4, '0')}`,
			storyId: idOf('a'),
			projectId,
			actorLabel: 'x',
			field: value(i),
			newValue: String(i),
			createdAt: new Date(Date.UTC(2026, 11, 1) + i),
		}))
		for (const some of splitEvery(rows, EVENT_ROWS_PER_INSERT)) await prisma.storyEvent.createMany({ data: some })
		const project = await prisma.project.findUniqueOrThrow({ where: { id: projectId }, select: EXPORT_PROJECT_SELECT })
		let text = ''
		for await (const piece of projectExportPieces(prisma, project)) text += piece
		const [story] = readProjectExport(JSON.parse(text)).stories
		expect(story.history).toHaveLength(6000)
		expect(story.history.filter(h => h.field === 'title')).toHaveLength(62)
		expect(story.history.find(h => h.field === 'position')?.to).toBe('203')
		expect(story.history.at(-1)?.to).toBe('6199')
	}, 60_000)
})

describe('across a deploy', () => {
	it('sends a tab opened before this no moves, which it could not show, and fills its page with the rest', async () => {
		const { act, drag, history, idOf } = await board(['a'], ['b'], ['c'])
		await act({ type: 'togglePriority', storyId: idOf('c') })
		await drag('c', '', 'ab')
		expect((await history('c', 'owner', '&limit=1')).map(e => e.field)).toEqual(['priority'])
		expect((await history('c', 'owner', '&limit=1&moves=1')).map(e => e.field)).toEqual(['position'])
	})

	it('records a drop from a tab that sends the position it worked out', async () => {
		const { act, lines, idOf, rows } = await board(['a'], ['b'], ['c'], ['i', 'unscheduled'])
		const send = (title: string, order: number) => act({ type: 'reorder', storyId: idOf(title), order, column: 'current' })
		await send('c', 0.5)
		await send('a', 0.1)
		expect(await lines('c')).toEqual(['You moved this up, above TR-2 b'])
		expect(await lines('a')).toEqual([])
		await send('i', 0.2)
		expect((await rows()).map(e => e.field)).toEqual(['position', 'state'])
	})
})
