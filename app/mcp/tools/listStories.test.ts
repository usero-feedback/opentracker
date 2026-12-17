import type { PrismaClient } from '@prisma/client'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { z } from 'zod'
import { createTestDb } from '~/test/d1'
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
		await add('Scheduled without an iteration', 'started', 6, null)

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
})
