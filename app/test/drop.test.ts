import type { PrismaClient } from '@prisma/client'
import type { AppLoadContext } from 'react-router'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { action } from '~/routes/tracker.$projectId'
import { jsonToFormData } from '~/utils/deserialise'
import { placeStory } from '~/utils/place-story.server'
import { compareCurrentOrder, type Drop } from '~/utils/story-position'
import { createTrackerDb, type StoryState } from '~/utils/tracker-db.server'
import { sessionCookie, testContext } from './context'
import { createTestDb } from './d1'

vi.mock('@aws-sdk/client-ses', () => ({ SESClient: class {}, SendEmailCommand: class {} }))

let prisma: PrismaClient
let dispose: () => Promise<void>
let context: AppLoadContext
let userId = ''
let cookie = ''

beforeAll(async () => {
	const db = await createTestDb()
	prisma = db.prisma
	dispose = db.dispose
	context = testContext(db.db)
	const user = await prisma.user.create({ data: { email: 'owner@example.com', password: 'x' } })
	userId = user.id
	cookie = await sessionCookie(context, user)
})

afterAll(async () => {
	await prisma.$disconnect()
	await dispose()
})

type Seed = [title: string, state?: StoryState, position?: number]

async function board(...seeds: Seed[]) {
	const { id: projectId } = await prisma.project.create({
		data: { name: 'Drops', userId, members: { create: { userId, role: 'owner' } } },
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
	const post = async (body: Record<string, unknown>): Promise<unknown> => {
		const request = new Request(`http://localhost/tracker/${projectId}`, {
			method: 'POST',
			headers: { Cookie: cookie },
			body: jsonToFormData({ type: 'reorder', ...body }),
		})
		const result = await action({ request, params: { projectId }, context })
		return result.data
	}
	const drop = (
		title: string,
		above: string,
		below: string,
		{ at = 0, ...columns }: Partial<Pick<Drop, 'from' | 'column' | 'at'>> = {},
	) =>
		post({
			storyId: idOf(title),
			from: 'current',
			column: 'current',
			...columns,
			above: [...above].map(idOf),
			below: [...below].map(idOf),
			at,
		})
	const order = async (icebox = false) => {
		const rows = await prisma.story.findMany({ where: { projectId, state: { not: 'accepted' } } })
		return rows
			.map(row => ({ ...row, state: row.state as StoryState }))
			.filter(row => (row.state === 'unscheduled') === icebox)
			.sort(compareCurrentOrder)
			.map(row => row.title)
			.join('')
	}
	const place = (title: string, before: string) =>
		placeStory(prisma, createTrackerDb(prisma, projectId), projectId, idOf(title), {
			placement: 'before',
			storyId: idOf(before),
		})
	const set = (title: string, data: { state?: StoryState; position?: number }) =>
		prisma.story.update({ where: { id: idOf(title) }, data })
	return { projectId, idOf, post, drop, order, place, set }
}

describe('a drop on the board', () => {
	it('lands where it was dropped when an agent has made room there meanwhile', async () => {
		// b and c have no room between them, so placing n there pushes c and d down
		const { drop, order, place } = await board(
			['a'],
			['b', 'unstarted', 1],
			['c', 'unstarted', 1],
			['d', 'unstarted', 1.0000000001],
			['e'],
			['n'],
			['x'],
		)
		await place('n', 'c')
		expect(await order()).toBe('abncdex')
		expect(await drop('x', 'dcba', 'en')).toMatchObject({ success: true })
		expect(await order()).toBe('abncdxe')
	})

	it('makes room itself, without changing the order of the rest', async () => {
		const { drop, order } = await board(['a', 'unstarted', 1], ['b', 'unstarted', 1], ['c', 'unstarted', 1], ['x'])
		await drop('x', 'a', 'bc')
		expect(await order()).toBe('axbc')
	})

	it('keeps its spot when a neighbour was moved, accepted or deleted meanwhile', async () => {
		const moved = await board(['a'], ['b'], ['c'], ['d'], ['x'])
		await moved.set('b', { position: 99 })
		await moved.drop('x', 'ba', 'cd')
		expect(await moved.order()).toBe('axcdb')

		const accepted = await board(['a'], ['b'], ['c'], ['d'], ['x'])
		await accepted.set('b', { state: 'accepted' })
		await accepted.drop('x', 'ba', 'cd')
		expect(await accepted.order()).toBe('axcd')

		const deleted = await board(['a'], ['b'], ['c'], ['d'], ['x'])
		await prisma.story.deleteMany({ where: { id: { in: [deleted.idOf('b'), deleted.idOf('c')] } } })
		await deleted.drop('x', 'ba', 'cd')
		expect(await deleted.order()).toBe('axd')
	})

	it('looks again when the others are shifted while it is being saved', async () => {
		const { projectId, idOf, order, set } = await board(['a'], ['b'], ['c'], ['x', 'unstarted', 0.5])
		const db = createTrackerDb(prisma, projectId)
		let shifted = false
		const slow = {
			...db,
			async reorderStory(...args: Parameters<typeof db.reorderStory>) {
				if (!shifted) {
					shifted = true
					await set('c', { position: 9 })
					await set('b', { position: 8 })
				}
				return db.reorderStory(...args)
			},
		}
		const spot = { above: [idOf('b'), idOf('a')], below: [idOf('c')], at: 1.5 }
		const placed = await placeStory(prisma, slow, projectId, idOf('x'), {
			placement: 'spot',
			from: 'current',
			column: 'current',
			...spot,
		})
		expect(placed).toMatchObject({ ok: true, above: idOf('b'), below: idOf('c') })
		expect(await order()).toBe('abxc')
	})

	it('goes across columns, into an empty one too', async () => {
		const { drop, order } = await board(['a'], ['b'], ['x', 'unscheduled'], ['y'])
		await drop('x', 'a', 'by', { from: 'icebox' })
		expect(await order()).toBe('axby')
		await drop('y', '', '', { column: 'icebox' })
		expect([await order(), await order(true)]).toEqual(['axb', 'y'])
	})

	it('leaves work in progress as it is when the story was started meanwhile', async () => {
		const { drop, order, set } = await board(['w', 'started'], ['v', 'started'], ['a'], ['b'], ['x'])
		await set('x', { state: 'started', position: 0.5 })
		expect(await drop('x', '', 'ab')).toMatchObject({ success: true })
		expect(await order()).toBe('wxvab')
	})

	it('says why when it can no longer be moved', async () => {
		const { drop, order, set, idOf } = await board(['a', 'unscheduled'], ['x', 'unscheduled'], ['y'], ['b'])
		await set('x', { state: 'started' })
		expect(await drop('x', '', 'a', { from: 'icebox', column: 'icebox' })).toEqual({
			error: 'Someone moved this story to Current / Backlog meanwhile, so it stays there.',
		})
		expect(await order()).toBe('xyb')
		await set('y', { state: 'accepted' })
		expect(await drop('y', '', 'b')).toEqual({ error: 'This story has been accepted, so it stays in Done.' })
		await prisma.story.delete({ where: { id: idOf('b') } })
		expect(await drop('b', '', 'x')).toEqual({ error: 'This story was deleted or moved to another project.' })
	})

	it('still takes a position, as a tab opened before this did', async () => {
		const { post, order, idOf } = await board(['a'], ['b'], ['x'])
		expect(await post({ storyId: idOf('x'), order: 0.5, column: 'current' })).toMatchObject({ success: true })
		expect(await order()).toBe('axb')
		expect(await post({ storyId: idOf('x'), column: 'current' })).toEqual({ error: 'Invalid action data' })
	})
})
