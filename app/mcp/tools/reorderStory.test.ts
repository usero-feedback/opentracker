import type { PrismaClient } from '@prisma/client'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { z } from 'zod'
import { notifyWritesThrough, type LiveChanges } from '~/live/notify.server'
import { createTestDb } from '~/test/d1'
import { errorOf, mcpContext, okOf, runTool } from '~/test/mcp'
import { placeStory } from '~/utils/place-story.server'
import { applyDrop, compareCurrentOrder, dropSpot } from '~/utils/story-position'
import { createTrackerDb } from '~/utils/tracker-db.server'
import type { McpContext } from '../types'
import { getPlan } from './getPlan'
import { listStories } from './listStories'
import { reorderStory } from './reorderStory'

const Neighbour = z.object({ id: z.string(), title: z.string() }).nullable()
const Placed = z.object({
	story: z.object({ id: z.string(), state: z.string(), iteration: z.number().nullable() }),
	above: Neighbour,
	below: Neighbour,
	note: z.string().nullable(),
})
const Listed = z.object({ stories: z.array(z.object({ id: z.string(), title: z.string(), state: z.string() })) })
const Plan = z.object({ releases: z.array(z.object({ projectedDate: z.string() })) })

let prisma: PrismaClient
let dispose: () => Promise<void>
let me: McpContext

beforeAll(async () => {
	const db = await createTestDb()
	prisma = db.prisma
	dispose = db.dispose
	me = await mcpContext(prisma, await prisma.user.create({ data: { email: 'me@example.com', password: 'x' } }), 'claude')
})

afterAll(async () => {
	await prisma.$disconnect()
	await dispose()
})

type Seed = [title: string, state: string, position?: number]

/** A project with these stories, each at its index unless given a position; ids are the project's id and the title. */
async function board(seeds: Seed[]) {
	const { id: projectId } = await prisma.project.create({
		data: { name: 'Order', userId: me.user.id, members: { create: { userId: me.user.id, role: 'owner' } } },
	})
	const idOf = (title: string) => `${projectId}-${title}`
	await prisma.story.createMany({
		data: seeds.map(([title, state, position], i) => ({
			id: idOf(title),
			projectId,
			number: i + 1,
			title,
			type: 'feature',
			state,
			iteration: state === 'unscheduled' ? null : 1,
			position: position ?? i,
		})),
	})
	const move = async (title: string, place: { before?: string; after?: string; to?: string }, ctx = me) => {
		const args: Record<string, unknown> = { projectId, storyId: idOf(title) }
		if (place.before !== undefined) args.beforeStoryId = idOf(place.before)
		if (place.after !== undefined) args.afterStoryId = idOf(place.after)
		if (place.to !== undefined) args.to = place.to
		return runTool(reorderStory, args, ctx)
	}
	const moved = async (...args: Parameters<typeof move>) => Placed.parse(okOf(await move(...args)))
	const list = async (icebox: boolean) => {
		const { stories } = Listed.parse(okOf(await runTool(listStories, { projectId, limit: 200 }, me)))
		return stories.filter(s => (s.state === 'unscheduled') === icebox).map(s => s.title)
	}
	const positions = async () => (await prisma.story.findMany({ where: { projectId } })).map(s => s.position)
	return { projectId, idOf, move, moved, backlog: () => list(false), icebox: () => list(true), positions }
}

const backlogOf = (...titles: string[]): Seed[] => titles.map(title => [title, 'unstarted'])

describe('reorder_story', () => {
	it('puts a story before or after another, or at either end', async () => {
		const { moved, backlog } = await board(backlogOf('a', 'b', 'c', 'd'))
		expect(await moved('d', { before: 'b' })).toMatchObject({ above: { title: 'a' }, below: { title: 'b' }, note: null })
		expect(await backlog()).toEqual(['a', 'd', 'b', 'c'])
		expect(await moved('a', { after: 'b' })).toMatchObject({ above: { title: 'b' }, below: { title: 'c' }, note: null })
		expect(await backlog()).toEqual(['d', 'b', 'a', 'c'])
		expect(await moved('c', { to: 'backlog_top' })).toMatchObject({ above: null, below: { title: 'd' }, note: null })
		expect(await moved('d', { to: 'backlog_bottom' })).toMatchObject({ above: { title: 'a' }, below: null, note: null })
		expect(await backlog()).toEqual(['c', 'b', 'a', 'd'])
	})

	it('changes state between the icebox and the backlog as dragging does, and records it', async () => {
		const { moved, backlog, icebox, idOf } = await board([
			['doing', 'started'],
			['next', 'unstarted'],
			['idea', 'unscheduled'],
			['wish', 'unscheduled'],
		])
		expect(await moved('wish', { before: 'next' })).toMatchObject({ story: { state: 'unstarted', iteration: 1 }, note: null })
		expect(await backlog()).toEqual(['doing', 'wish', 'next'])
		expect(await moved('doing', { to: 'icebox_top' })).toMatchObject({ story: { state: 'unscheduled', iteration: null } })
		expect(await moved('next', { after: 'idea' })).toMatchObject({ story: { state: 'unscheduled' }, above: { title: 'idea' } })
		expect(await icebox()).toEqual(['doing', 'idea', 'next'])
		const events = await prisma.storyEvent.findMany({ where: { storyId: idOf('wish') } })
		expect(events).toMatchObject([{ field: 'state', oldValue: 'unscheduled', newValue: 'unstarted', actorLabel: 'claude' }])
	})

	it('keeps work in progress above unstarted stories, and says when that stopped it', async () => {
		const seeds: Seed[] = [
			['s1', 'started'],
			['s2', 'finished'],
			['u1', 'unstarted'],
			['u2', 'unstarted'],
		]
		const { moved, backlog } = await board(seeds)
		const clamped = await moved('u2', { before: 's1' })
		expect(clamped).toMatchObject({ above: { title: 's2' }, below: { title: 'u1' } })
		expect(clamped.note).toContain('Work in progress stands above')
		expect((await moved('u1', { after: 's2' })).note).toBeNull()
		const stopped = await moved('s1', { to: 'backlog_bottom' })
		expect(stopped).toMatchObject({ above: { title: 's2' }, below: { title: 'u1' } })
		expect(stopped.note).toContain('Work in progress stands above')
		expect((await moved('u2', { to: 'backlog_top' })).note).toBeNull()
		expect(await backlog()).toEqual(['s2', 's1', 'u2', 'u1'])
	})

	it('refuses accepted stories, unknown ones, itself, and anything but one place', async () => {
		const { move, projectId, idOf } = await board([...backlogOf('a', 'b'), ['done', 'accepted']])
		const elsewhere = await board(backlogOf('far'))
		expect(errorOf(await move('done', { to: 'backlog_top' }))).toBe('Accepted stories cannot be moved.')
		expect(errorOf(await move('a', { after: 'done' }))).toContain('is accepted, so it is not in the backlog')
		expect(errorOf(await move('a', { after: 'a' }))).toContain('before or after itself')
		expect(errorOf(await move('nope', { to: 'backlog_top' }))).toContain('not found')
		const far = { projectId, storyId: idOf('a'), beforeStoryId: elsewhere.idOf('far') }
		expect(errorOf(await runTool(reorderStory, far, me))).toContain('not found')
		expect(errorOf(await move('a', {}))).toContain('exactly one')
		expect(errorOf(await move('a', { before: 'b', to: 'backlog_top' }))).toContain('exactly one')
	})

	it('refuses a viewer', async () => {
		const { move, projectId } = await board(backlogOf('a', 'b'))
		const viewer = await mcpContext(prisma, await prisma.user.create({ data: { email: 'viewer@example.com', password: 'x' } }))
		await prisma.projectMember.create({ data: { projectId, userId: viewer.user.id, role: 'viewer' } })
		expect(errorOf(await move('b', { before: 'a' }, viewer))).toContain('viewer')
	})

	it('tells open boards, but not when the story is already there', async () => {
		const { move, projectId } = await board(backlogOf('a', 'b', 'c'))
		const changes: LiveChanges = new Map()
		notifyWritesThrough(prisma, changes)
		okOf(await move('a', { before: 'b' }))
		expect(changes.size).toBe(0)
		okOf(await move('c', { before: 'b' }))
		expect([...changes.keys()]).toEqual([projectId])
		notifyWritesThrough(prisma, new Map())
	})

	it('moves the release dates get_plan gives', async () => {
		const { moved, projectId, idOf } = await board(backlogOf('big', 'other', 'launch'))
		await prisma.project.update({ where: { id: projectId }, data: { velocity: 8 } })
		await prisma.story.updateMany({ where: { projectId }, data: { points: 8 } })
		await prisma.story.update({ where: { id: idOf('launch') }, data: { type: 'release', points: null } })
		const date = async () => Plan.parse(okOf(await runTool(getPlan, { projectId }, me))).releases[0].projectedDate
		const before = await date()
		await moved('other', { after: 'launch' })
		expect(new Date(before).getTime() - new Date(await date()).getTime()).toBe(7 * 24 * 60 * 60 * 1000)
	})
})

describe('reorder_story and the board', () => {
	it('lands where a drag of the same card would', async () => {
		const states = ['unstarted', 'started', 'unstarted', 'finished', 'unstarted', 'rejected', 'unstarted', 'delivered']
		// Older rows: unstarted stories stored above work in progress
		const { projectId, idOf, moved, backlog } = await board(states.map((state, i): Seed => [`s${i}`, state, (i * 5) % 8]))
		const db = createTrackerDb(prisma, projectId)
		for (let step = 0; step < 24; step++) {
			const [dragged, over] = [(step * 3) % 8, (step * 5 + 1) % 8]
			if (dragged === over) continue
			const placement = step % 2 === 0 ? 'before' : 'after'
			const { current } = await db.getBoardStories()
			const card = current.find(s => s.id === idOf(`s${dragged}`))
			if (!card) throw new Error('story lost')
			const spot = dropSpot(current, card.id, card.state, idOf(`s${over}`), placement)
			if (!spot) throw new Error('nowhere to drop')
			const changed = applyDrop(current, card.id, { ...spot, from: 'current', column: 'current' })
			const expected = current
				.map(s => changed.find(c => c.id === s.id) ?? s)
				.sort(compareCurrentOrder)
				.map(s => s.title)
			await moved(`s${dragged}`, { [placement]: `s${over}` })
			expect(await backlog()).toEqual(expected)
		}
	})
})

describe('reorder_story under pressure', () => {
	it('puts a story between two that share a position, and leaves the rest in order', async () => {
		const { moved, backlog, positions } = await board([
			['a', 'unstarted', 1],
			['b', 'unstarted', 5],
			['c', 'unstarted', 5],
			['d', 'unstarted', 5],
			['e', 'unstarted', 9],
		])
		expect(await moved('e', { before: 'c' })).toMatchObject({ above: { title: 'b' }, below: { title: 'c' }, note: null })
		expect(await backlog()).toEqual(['a', 'b', 'e', 'c', 'd'])
		expect(new Set((await positions()).slice(0, 3)).size).toBe(3)
	})

	it('keeps the order of stories crowded together by many drags to one spot', async () => {
		// Each drag halves the gap above the last one, down to gaps that adding 1 would round away
		const crowd = Array.from({ length: 60 }, (_, i): Seed => [`c${i}`, 'unstarted', 2 ** -(i + 1)])
		const { moved, backlog, positions } = await board([['first', 'unstarted', 0], ...crowd, ['mover', 'unstarted', 5]])
		const before = await backlog()
		expect(await moved('mover', { after: 'first' })).toMatchObject({ above: { title: 'first' }, note: null })
		expect(await backlog()).toEqual(['first', 'mover', ...before.filter(title => title !== 'first' && title !== 'mover')])
		expect(new Set(await positions()).size).toBe(62)
	})

	it('makes room by moving only the crowded stories, so the rest do not look edited', async () => {
		const { moved, projectId } = await board([
			['a', 'unstarted', 1],
			['b', 'unstarted', 1],
			['c', 'unstarted', 2],
			['d', 'unstarted', 3],
			['mover', 'unstarted', 4],
		])
		const changed = async () =>
			new Map((await prisma.story.findMany({ where: { projectId } })).map(s => [s.title, s.updatedAt.getTime()]))
		const before = await changed()
		await new Promise(resolve => setTimeout(resolve, 5))
		await moved('mover', { before: 'b' })
		const after = await changed()
		expect([...after].filter(([title, at]) => at !== before.get(title)).map(([title]) => title)).toEqual(['b', 'mover'])
	})

	// The second agent makes its room after the first has worked out what to move and before it saves
	const interrupted = async (state: string, meanwhile: (idOf: (title: string) => string) => Promise<unknown>) => {
		const { projectId, idOf, moved, backlog } = await board([
			['s0', state, 5 - 2e-9],
			['s1', state, 5 - 1e-9],
			['s2', state, 5],
			['s3', state, 5],
			['s4', state, 5],
			['s5', state, 9],
			['early', state, 20],
			['late', state, 21],
		])
		const unmoved = async () => (await backlog()).filter(title => title !== 'early' && title !== 'late')
		const before = await unmoved()
		const db = createTrackerDb(prisma, projectId)
		let interruptions = 0
		const racing: typeof db = {
			...db,
			async makeRoomBetween(...args) {
				if (interruptions++ === 0) {
					expect((await moved('late', { after: 's2' })).note).toBeNull()
					await meanwhile(idOf)
				}
				return db.makeRoomBetween(...args)
			},
		}
		const place = { placement: 'after', storyId: idOf('s0') } as const
		const placed = await placeStory(prisma, racing, projectId, idOf('early'), place)
		expect(placed).toMatchObject({ ok: true, above: idOf('s0'), exact: true })
		expect(interruptions).toBeGreaterThan(0)
		expect(await unmoved()).toEqual(before)
	}

	it('keeps the order when two agents make room in the same crowded spot at once', async () => {
		await interrupted('unstarted', () => Promise.resolve())
	})

	it('keeps the order when the stories in the way have been finished meanwhile', async () => {
		await interrupted('started', idOf => {
			const id = { in: ['s3', 's4', 'late'].map(idOf) }
			return prisma.story.updateMany({ where: { id }, data: { state: 'finished' } })
		})
	})

	it('never runs out of room in one spot', async () => {
		const { moved, backlog, positions } = await board(backlogOf('a', 'b', 'top', 'target'))
		// Each move halves the gap above the target, more often than a number has room for
		for (let i = 0; i < 90; i++) await moved(i % 2 === 0 ? 'a' : 'b', { before: 'target' })
		expect(await backlog()).toEqual(['top', 'a', 'b', 'target'])
		expect(new Set(await positions()).size).toBe(4)
	}, 60_000)

	it('keeps every story, with its own position, when agents reorder at once', async () => {
		const movers = Array.from({ length: 8 }, (_, i) => `m${i}`)
		const { moved, backlog, positions } = await board([
			...movers.slice(0, 4).map((title): Seed => [title, 'unstarted', 0]),
			['target', 'unstarted', 0],
			['last', 'unstarted', 1],
			...movers.slice(4).map((title): Seed => [title, 'unscheduled', 0]),
		])
		for (let round = 0; round < 4; round++) {
			await Promise.all(movers.map(title => moved(title, { before: 'target' })))
			const order = await backlog()
			expect(order).toHaveLength(10)
			expect(order.slice(-2)).toEqual(['target', 'last'])
			expect(new Set(await positions()).size).toBe(10)

			await Promise.all(movers.map((title, i) => moved(title, { to: i % 2 === 0 ? 'backlog_top' : 'backlog_bottom' })))
			const ends = await backlog()
			expect([...ends].sort()).toEqual([...order].sort())
			expect(ends.slice(4, 6)).toEqual(['target', 'last'])
			expect(new Set(await positions()).size).toBe(10)
		}
	}, 60_000)

	it('never pulls back a story someone accepts at the same moment', async () => {
		const { projectId, idOf } = await board([
			['review', 'delivered'],
			['idea', 'unscheduled'],
		])
		const db = createTrackerDb(prisma, projectId)
		const id = idOf('review')
		let accepted = false
		const racing: typeof db = {
			...db,
			async getStoryState(storyId) {
				const state = await db.getStoryState(storyId)
				// The accept lands right after the move has read the story
				if (!accepted) {
					accepted = true
					await db.acceptStory(id)
				}
				return state
			},
		}
		const result = await placeStory(prisma, racing, projectId, id, { placement: 'top', column: 'icebox' })
		expect(result).toEqual({ ok: false, reason: 'accepted', error: 'Accepted stories cannot be moved.' })
		expect(await prisma.story.findUniqueOrThrow({ where: { id } })).toMatchObject({ state: 'accepted', iteration: 1 })
	})
})
