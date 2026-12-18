import type { PrismaClient } from '@prisma/client'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { z } from 'zod'
import { createTestDb } from '~/test/d1'
import { compareCurrentOrder, comparePosition } from '~/utils/story-position'
import { createTrackerDb } from '~/utils/tracker-db.server'
import { mcpContext, okOf, runTool } from '~/test/mcp'
import type { McpContext } from '../types'
import { createProject } from './createProject'
import { createStory } from './createStory'
import { listStories } from './listStories'

let prisma: PrismaClient
let dispose: () => Promise<void>
let me: McpContext

const Listed = z.object({ stories: z.array(z.object({ title: z.string(), state: z.string() })), totalCount: z.number() })

beforeAll(async () => {
	const db = await createTestDb()
	prisma = db.prisma
	dispose = db.dispose
	me = await mcpContext(prisma, await prisma.user.create({ data: { email: 'me@example.com', password: 'x' } }))
})

afterAll(async () => {
	await prisma.$disconnect()
	await dispose()
})

describe('list_stories', () => {
	it('orders the board then the icebox by state, whatever the stored iteration says', async () => {
		const projectId = String(okOf(await runTool(createProject, { name: 'Order' }, me)).id)
		const add = async (title: string, state: string, position: number, iteration: number | null) => {
			const id = String(okOf(await runTool(createStory, { projectId, title, state }, me)).id)
			await prisma.story.update({ where: { id }, data: { position, iteration } })
		}
		await add('Iced with an iteration', 'unscheduled', 0, 1)
		await add('Iced', 'unscheduled', 1, null)
		await add('Scheduled', 'unstarted', 5, 1)
		await add('Scheduled without an iteration', 'unstarted', 6, null)

		const listed = Listed.parse(okOf(await runTool(listStories, { projectId }, me)))
		expect(listed.stories.map(s => s.title)).toEqual([
			'Scheduled',
			'Scheduled without an iteration',
			'Iced with an iteration',
			'Iced',
		])
		expect(listed.totalCount).toBe(4)

		const secondPage = Listed.parse(okOf(await runTool(listStories, { projectId, offset: 1, limit: 2 }, me)))
		expect(secondPage.stories.map(s => s.title)).toEqual(['Scheduled without an iteration', 'Iced with an iteration'])
	})

	it('lists work in progress above unstarted stories stored above it, as the board shows them, across pages', async () => {
		const projectId = String(okOf(await runTool(createProject, { name: 'Legacy order' }, me)).id)
		const add = async (title: string, state: string, position: number) => {
			const id = String(okOf(await runTool(createStory, { projectId, title, state }, me)).id)
			await prisma.story.update({ where: { id }, data: { position } })
		}
		await add('Old unstarted', 'unstarted', 0)
		await add('Finished', 'finished', 1)
		await add('Next', 'unstarted', 2)
		await add('Rejected', 'rejected', 3)
		await add('Iced', 'unscheduled', 0)

		const all = Listed.parse(okOf(await runTool(listStories, { projectId }, me)))
		expect(all.stories.map(s => s.title)).toEqual(['Finished', 'Rejected', 'Old unstarted', 'Next', 'Iced'])
		const pages = await Promise.all(
			[0, 2, 4].map(offset => runTool(listStories, { projectId, offset, limit: 2 }, me).then(r => Listed.parse(okOf(r)))),
		)
		expect(pages.flatMap(p => p.stories.map(s => s.title))).toEqual(all.stories.map(s => s.title))
		expect(
			(await runTool(listStories, { projectId, offset: 1, limit: 2 }, me).then(r => Listed.parse(okOf(r)))).stories.map(
				s => s.title,
			),
		).toEqual(['Rejected', 'Old unstarted'])
	})

	it('parallel creates get their own positions, and the board shows them in the order agents list them', async () => {
		const projectId = String(okOf(await runTool(createProject, { name: 'Parallel' }, me)).id)
		const titles = Array.from({ length: 10 }, (_, i) => `Parallel ${i}`)
		await Promise.all(titles.map(title => runTool(createStory, { projectId, title }, me)))
		await Promise.all(titles.map(title => runTool(createStory, { projectId, title: `${title} current`, state: 'unstarted' }, me)))

		const db = createTrackerDb(prisma, projectId)
		const [icebox, current] = await Promise.all([db.getIceboxStories(), db.getCurrentStories()])
		expect(new Set(icebox.map(s => s.position)).size).toBe(10)
		expect(new Set(current.map(s => s.position)).size).toBe(10)
		const board = [...[...current].sort(compareCurrentOrder), ...[...icebox].sort(comparePosition)].map(s => s.title)
		const listed = Listed.parse(okOf(await runTool(listStories, { projectId }, me)))
		expect(listed.stories.map(s => s.title)).toEqual(board)
	})
})
