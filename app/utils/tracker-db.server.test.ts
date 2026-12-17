import type { PrismaClient } from '@prisma/client'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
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

describe('board loader queries', () => {
	it('counts and sums each column with one aggregate', async () => {
		expect(await createTrackerDb(prisma, projectId).getStats()).toEqual({
			currentCount: 3,
			currentPoints: 5,
			backlogCount: 1,
			backlogPoints: 4,
			iceboxCount: 1,
			doneCount: 3,
		})
	})

	it('loads full rows only for stories accepted since a date, falling back to updatedAt', async () => {
		const db = createTrackerDb(prisma, projectId)
		const recent = await db.getDoneStories(at('2026-12-15T00:00:00Z'))
		expect(recent.map(s => s.points).sort()).toEqual([1, 2])
		expect(await db.getDoneStories()).toHaveLength(3)
	})

	it('gives velocity points and accept dates for every accepted story', async () => {
		const points = await createTrackerDb(prisma, projectId).getAcceptedPoints()
		expect(points.map(p => [p.points, p.acceptedAt.toISOString()]).sort()).toEqual([
			[1, '2026-12-16T00:00:00.000Z'],
			[2, '2026-12-15T00:00:00.000Z'],
			[8, '2026-12-01T00:00:00.000Z'],
		])
	})
})
