import type { PrismaClient } from '@prisma/client'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { z } from 'zod'
import { createTestDb } from '~/test/d1'
import { mcpContext, okOf, runTool } from '~/test/mcp'
import type { McpContext } from '../types'
import { createProject } from './createProject'
import { createStory } from './createStory'
import { getStory } from './getStory'
import { listStories } from './listStories'
import { nextStory } from './nextStory'
import { updateStory } from './updateStory'

let prisma: PrismaClient
let dispose: () => Promise<void>
let me: McpContext

const Listed = z.object({ stories: z.array(z.object({ id: z.string(), blockedReason: z.string().nullable() })) })
const Empty = z.object({ story: z.null(), message: z.string(), counts: z.object({ blocked: z.number() }) })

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

describe('blockedReason over MCP', () => {
	it('blocks with update_story, shows on get_story and list_stories, keeps next_story off it, and null unblocks', async () => {
		const projectId = String(okOf(await runTool(createProject, { name: 'Blocked' }, me)).id)
		const storyId = String(okOf(await runTool(createStory, { projectId, title: 'Pay out', state: 'unstarted' }, me)).id)

		const blocked = okOf(await runTool(updateStory, { projectId, storyId, blockedReason: '  Waiting on bank keys ' }, me))
		expect(blocked.blockedReason).toBe('Waiting on bank keys')
		expect(okOf(await runTool(getStory, { projectId, storyId }, me)).blockedReason).toBe('Waiting on bank keys')
		const listed = Listed.parse(okOf(await runTool(listStories, { projectId }, me)))
		expect(listed.stories.find(s => s.id === storyId)?.blockedReason).toBe('Waiting on bank keys')

		const empty = Empty.parse(okOf(await runTool(nextStory, { projectId, start: false }, me)))
		expect(empty.counts.blocked).toBe(1)
		expect(empty.message).toContain('is blocked (1); update_story blockedReason null unblocks one')

		const unblocked = okOf(await runTool(updateStory, { projectId, storyId, blockedReason: null }, me))
		expect(unblocked.blockedReason).toBeNull()
		expect(okOf(await runTool(nextStory, { projectId, start: false }, me)).story).toMatchObject({ id: storyId })
	})

	it('refuses an empty reason', async () => {
		const projectId = String(okOf(await runTool(createProject, { name: 'Empty' }, me)).id)
		const storyId = String(okOf(await runTool(createStory, { projectId, title: 'x' }, me)).id)
		expect(() => runTool(updateStory, { projectId, storyId, blockedReason: '   ' }, me)).toThrow()
	})
})
