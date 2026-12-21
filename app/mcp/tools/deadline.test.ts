import type { PrismaClient } from '@prisma/client'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { z } from 'zod'
import { createTestDb } from '~/test/d1'
import { errorOf, mcpContext, okOf, runTool } from '~/test/mcp'
import type { McpContext } from '../types'
import { createProject } from './createProject'
import { createStory } from './createStory'
import { getStory } from './getStory'
import { updateStory } from './updateStory'

let prisma: PrismaClient
let dispose: () => Promise<void>
let me: McpContext
let projectId: string

const History = z.object({
	history: z.array(z.object({ field: z.string(), oldValue: z.string().nullable(), newValue: z.string().nullable() })),
})

beforeAll(async () => {
	const db = await createTestDb()
	prisma = db.prisma
	dispose = db.dispose
	me = await mcpContext(prisma, await prisma.user.create({ data: { email: 'me@example.com', password: 'x' } }))
	projectId = String(okOf(await runTool(createProject, { name: 'Deadlines' }, me)).id)
})

afterAll(async () => {
	await prisma.$disconnect()
	await dispose()
})

const add = async (type: string) => String(okOf(await runTool(createStory, { projectId, title: type, type }, me)).id)
const update = (storyId: string, fields: Record<string, unknown>) => runTool(updateStory, { projectId, storyId, ...fields }, me)

describe('update_story deadline', () => {
	it('sets, changes and clears it, each in the history', async () => {
		const storyId = await add('release')
		expect(okOf(await update(storyId, { deadline: '2027-01-10' })).deadline).toBe('2027-01-10')
		expect(okOf(await update(storyId, { deadline: '2027-02-28' })).deadline).toBe('2027-02-28')
		expect(okOf(await update(storyId, { title: 'Launch' })).deadline).toBe('2027-02-28')
		expect(okOf(await update(storyId, { deadline: null })).deadline).toBeNull()
		const { history } = History.parse(okOf(await runTool(getStory, { projectId, storyId }, me)))
		const changes = history.filter(e => e.field === 'deadline').map(e => [e.oldValue, e.newValue])
		expect(changes).toHaveLength(3)
		expect(changes).toEqual(
			expect.arrayContaining([
				[null, '2027-01-10'],
				['2027-01-10', '2027-02-28'],
				['2027-02-28', null],
			]),
		)
	})

	it('refuses it on anything that is not a release, and changes nothing', async () => {
		const storyId = await add('feature')
		expect(errorOf(await update(storyId, { title: 'New', deadline: '2027-01-10' }))).toBe('Only releases can have a deadline.')
		expect(await prisma.story.findUniqueOrThrow({ where: { id: storyId } })).toMatchObject({ title: 'feature', deadline: null })
		expect(okOf(await update(storyId, { type: 'release', deadline: '2027-01-10' }))).toMatchObject({
			type: 'release',
			deadline: '2027-01-10',
		})
		expect(errorOf(await update(storyId, { type: 'chore', deadline: '2027-01-11' }))).toBe('Only releases can have a deadline.')
		expect(okOf(await update(storyId, { type: 'chore' }))).toMatchObject({ type: 'chore', deadline: null })
	})

	it('refuses a date that does not exist', () => {
		const parse = (deadline: string) =>
			z.object(updateStory.inputSchema).strict().safeParse({ projectId, storyId: 's', deadline }).success
		expect(parse('2028-02-29')).toBe(true)
		for (const bad of ['2027-02-29', '2027-13-01', '10 Jan 2027', '']) expect(parse(bad), bad).toBe(false)
	})
})
