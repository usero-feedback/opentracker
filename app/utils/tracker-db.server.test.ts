import type { PrismaClient } from '@prisma/client'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { notifyWritesThrough, type LiveChanges } from '~/live/notify.server'
import { createTestDb } from '~/test/d1'
import { createTrackerDb } from './tracker-db.server'

let prisma: PrismaClient
let dispose: () => Promise<void>
let projectId: string

const at = (iso: string) => new Date(iso)

beforeAll(async () => {
	const db = await createTestDb()
	prisma = db.prisma
	dispose = db.dispose
	const user = await prisma.user.create({ data: { email: 'me@example.com', password: 'x' } })
	projectId = (await prisma.project.create({ data: { name: 'Board', userId: user.id } })).id
	const rows: Array<{ state: string; points: number | null; acceptedAt?: Date; updatedAt?: Date; iteration: number | null }> = [
		{ state: 'unscheduled', points: 2, iteration: null },
		{ state: 'unstarted', points: 4, iteration: 1 },
		{ state: 'started', points: 1, iteration: 1 },
		{ state: 'rejected', points: null, iteration: 1 },
		{ state: 'accepted', points: 8, acceptedAt: at('2026-12-01T00:00:00Z'), iteration: 1 },
		{ state: 'accepted', points: 2, acceptedAt: at('2026-12-15T00:00:00Z'), iteration: 3 },
		{ state: 'accepted', points: 1, updatedAt: at('2026-12-16T00:00:00Z'), iteration: 3 },
	]
	await prisma.story.createMany({
		data: rows.map((row, i) => ({
			projectId,
			number: i + 1,
			title: `Story ${i + 1}`,
			type: 'feature',
			state: row.state,
			points: row.points,
			iteration: row.iteration,
			acceptedAt: row.acceptedAt,
			updatedAt: row.updatedAt,
			position: i,
		})),
	})
})

afterAll(async () => {
	await prisma.$disconnect()
	await dispose()
})

describe('toggleTask', () => {
	const tasks = 'Intro\n\n- [ ] One\n- [ ] Two\n- [x] Three'
	// Its own project, so the loader counts below don't see these stories
	let tasksProjectId: string
	beforeAll(async () => {
		const { userId } = await prisma.project.findUniqueOrThrow({ where: { id: projectId } })
		tasksProjectId = (await prisma.project.create({ data: { name: 'Tasks', userId } })).id
	})
	const newStory = async (number: number) =>
		(
			await prisma.story.create({
				data: { projectId: tasksProjectId, number, title: 'Tasks', type: 'feature', description: tasks },
			})
		).id
	const saved = async (id: string) => (await prisma.story.findUniqueOrThrow({ where: { id } })).description

	it('keeps both of two concurrent ticks', async () => {
		const db = createTrackerDb(prisma, tasksProjectId)
		const id = await newStory(101)
		const results = await Promise.all([db.toggleTask(id, 2, true, 'One'), db.toggleTask(id, 3, true, 'Two')])
		expect(results.map(r => r.status)).toEqual(['ok', 'ok'])
		expect(await saved(id)).toBe('Intro\n\n- [x] One\n- [x] Two\n- [x] Three')
	})

	it('treats a tick that is already applied as done, and unticks', async () => {
		const db = createTrackerDb(prisma, tasksProjectId)
		const id = await newStory(102)
		expect(await db.toggleTask(id, 4, true, 'Three')).toEqual({ status: 'ok', description: tasks })
		expect(await db.toggleTask(id, 4, false, 'Three')).toEqual({
			status: 'ok',
			description: tasks.replace('[x] Three', '[ ] Three'),
		})
	})

	it('refuses a line that is not that task any more, and a story outside the project', async () => {
		const db = createTrackerDb(prisma, tasksProjectId)
		const id = await newStory(103)
		expect(await db.toggleTask(id, 2, true, 'Two')).toEqual({ status: 'conflict' })
		expect(await db.toggleTask(id, 0, true, 'Intro')).toEqual({ status: 'conflict' })
		expect(await saved(id)).toBe(tasks)
		expect(await createTrackerDb(prisma, 'other-project').toggleTask(id, 2, true, 'One')).toEqual({ status: 'notFound' })
	})

	it('tells open boards about a tick that changed the story, and only then', async () => {
		const db = createTrackerDb(prisma, tasksProjectId)
		const id = await newStory(104)
		const changes: LiveChanges = new Map()
		notifyWritesThrough(prisma, changes)
		await db.toggleTask(id, 4, true, 'Three')
		await db.toggleTask(id, 2, true, 'Two')
		expect(changes.size).toBe(0)
		await db.toggleTask(id, 2, true, 'One')
		expect(changes).toEqual(new Map([[tasksProjectId, new Set([id])]]))
	})
})

describe('board loader queries', () => {
	it('puts each story in its column', async () => {
		const { current, icebox, accepted } = await createTrackerDb(prisma, projectId).getBoardStories()
		expect([current.length, icebox.length, accepted.length]).toEqual([3, 1, 3])
	})

	it('loads full rows only for stories accepted since a date, falling back to updatedAt', async () => {
		const db = createTrackerDb(prisma, projectId)
		const recent = (await db.getBoardStories(at('2026-12-15T00:00:00Z'))).accepted
		expect(recent.map(s => s.points).sort()).toEqual([1, 2])
		expect((await db.getBoardStories()).accepted).toHaveLength(3)
	})

	it('gives Done the points and accept date of every accepted story, and other views their number', async () => {
		const db = createTrackerDb(prisma, projectId)
		expect(await db.countAccepted()).toBe(3)
		const points = await db.getAcceptedPoints()
		expect(points.map(p => [p.points, p.acceptedAt.toISOString()]).sort()).toEqual([
			[1, '2026-12-16T00:00:00.000Z'],
			[2, '2026-12-15T00:00:00.000Z'],
			[8, '2026-12-01T00:00:00.000Z'],
		])
	})
})

describe('updateStoryFields', () => {
	// movesFrom is for a whole database handle (GitHub), onlyFrom for one write (reordering); a write has to pass both
	it.each([
		{ state: 'started', movesFrom: undefined, onlyFrom: undefined, moves: true },
		{ state: 'started', movesFrom: ['started', 'rejected'], onlyFrom: undefined, moves: true },
		{ state: 'accepted', movesFrom: ['started', 'rejected'], onlyFrom: undefined, moves: false },
		{ state: 'started', movesFrom: undefined, onlyFrom: 'started', moves: true },
		{ state: 'accepted', movesFrom: undefined, onlyFrom: 'started', moves: false },
		{ state: 'started', movesFrom: ['started', 'rejected'], onlyFrom: 'started', moves: true },
		{ state: 'rejected', movesFrom: ['started', 'rejected'], onlyFrom: 'started', moves: false },
		{ state: 'accepted', movesFrom: ['started', 'rejected'], onlyFrom: 'accepted', moves: false },
	] as const)(
		'from $state, with movesFrom $movesFrom and onlyFrom $onlyFrom: $moves',
		async ({ state, movesFrom, onlyFrom, moves }) => {
			const { userId } = await prisma.project.findUniqueOrThrow({ where: { id: projectId } })
			const project = await prisma.project.create({ data: { name: 'Guards', userId } })
			const { id } = await prisma.story.create({
				data: { projectId: project.id, number: 1, title: 'Tax', type: 'feature', state, iteration: 1 },
			})
			const db = createTrackerDb(prisma, project.id, { movesFrom })
			expect(await db.updateStoryFields(id, { state: 'finished' }, onlyFrom)).toBe(moves)
			expect((await db.getStoryState(id))?.state).toBe(moves ? 'finished' : state)
			expect(await db.getStoryHistory(id, 10)).toHaveLength(moves ? 1 : 0)
		},
	)
})

describe('createStory', () => {
	it('places a story created in progress where a transition would, not at the end of Current', async () => {
		const owner = await prisma.user.create({ data: { email: 'create@example.com', password: 'x' } })
		const project = await prisma.project.create({ data: { name: 'Create', userId: owner.id } })
		const db = createTrackerDb(prisma, project.id)
		const add = (title: string, state: 'unstarted' | 'started' | 'finished' | 'unscheduled') =>
			db.createStory({
				title,
				description: '',
				type: 'feature',
				state,
				points: null,
				priority: false,
				iteration: state === 'unscheduled' ? null : 1,
				deadline: null,
				labels: [],
			})
		await add('Finished', 'finished')
		await add('Waiting', 'unstarted')
		await add('Also waiting', 'unstarted')
		await add('Begun', 'started')
		await add('Iced', 'unscheduled')
		await add('Later', 'unstarted')

		const { current, icebox } = await db.getBoardStories()
		expect(current.map(s => s.title)).toEqual(['Finished', 'Begun', 'Waiting', 'Also waiting', 'Later'])
		expect(icebox.map(s => s.title)).toEqual(['Iced'])
	})
})
