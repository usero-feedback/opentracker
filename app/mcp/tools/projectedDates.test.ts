import type { PrismaClient } from '@prisma/client'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { z } from 'zod'
import { createTestDb } from '~/test/d1'
import { mcpContext, okOf, runTool } from '~/test/mcp'
import type { McpContext } from '../types'
import { createEpic } from './createEpic'
import { createProject } from './createProject'
import { createStory } from './createStory'
import { getStory } from './getStory'
import { listEpics } from './listEpics'
import { listStories } from './listStories'

let prisma: PrismaClient
let dispose: () => Promise<void>
let me: McpContext

const Dated = z.object({ title: z.string(), projectedDate: z.string().nullable() })
const Stories = z.object({ stories: z.array(Dated) })
const Epics = z.object({
	epics: z.array(z.object({ name: z.string(), projectedDate: z.string().nullable(), icebox: z.number() })),
})

const DAY_MS = 24 * 60 * 60 * 1000
const dayFromNow = (days: number) => new Date(Date.now() + days * DAY_MS).toISOString().slice(0, 10)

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

async function project(velocity: number) {
	const projectId = String(okOf(await runTool(createProject, { name: 'Dates', velocity }, me)).id)
	const add = async (title: string, fields: Record<string, unknown>) =>
		String(okOf(await runTool(createStory, { projectId, title, ...fields }, me)).id)
	const dates = async () => {
		const { stories } = Stories.parse(okOf(await runTool(listStories, { projectId }, me)))
		return Object.fromEntries(stories.map(s => [s.title, s.projectedDate]))
	}
	return { projectId, add, dates }
}

describe('projectedDate', () => {
	it('is on planned releases only, from the board order, and the same from get_story', async () => {
		const { projectId, add, dates } = await project(4)
		await add('This week', { state: 'unstarted', points: 4 })
		await add('Beta', { state: 'unstarted', type: 'release' })
		await add('Next week', { state: 'unstarted', points: 4 })
		const launch = await add('Launch', { state: 'unstarted', type: 'release' })
		await add('Someday', { type: 'release' })
		await add('Shipped', { state: 'accepted', type: 'release' })

		expect(await dates()).toEqual({
			'This week': null,
			Beta: dayFromNow(6),
			'Next week': null,
			Launch: dayFromNow(13),
			Someday: null,
		})
		expect(Dated.parse(okOf(await runTool(getStory, { projectId, storyId: launch }, me))).projectedDate).toBe(dayFromNow(13))
		// The project's own velocity, as set on the board
		await prisma.project.update({ where: { id: projectId }, data: { velocityOverride: 8 } })
		expect(await dates()).toMatchObject({ Launch: dayFromNow(6) })
	})

	it('counts what is accepted this iteration, and no points on a bug the project does not estimate', async () => {
		const { projectId, add, dates } = await project(8)
		const bug = await add('Bug', { state: 'unstarted', type: 'bug' })
		await prisma.story.update({ where: { id: bug }, data: { points: 8 } })
		await add('Feature', { state: 'unstarted', points: 4 })
		await add('Release', { state: 'unstarted', type: 'release' })
		expect(await dates()).toMatchObject({ Release: dayFromNow(6) })
		await add('Done', { state: 'accepted', points: 8 })
		expect(await dates()).toMatchObject({ Release: dayFromNow(13) })
		await prisma.project.update({ where: { id: projectId }, data: { estimateBugsAndChores: true } })
		expect(await dates()).toMatchObject({ Release: dayFromNow(20) })
	})

	it('dates an epic by its last planned story, with the icebox counted apart', async () => {
		const { projectId, add } = await project(4)
		for (const name of ['billing', 'ideas', 'done', 'empty']) await runTool(createEpic, { projectId, name }, me)
		await add('First', { state: 'unstarted', points: 4, labels: ['billing'] })
		await add('Second', { state: 'unstarted', points: 4, labels: ['billing'] })
		await add('Unrelated', { state: 'unstarted', points: 4 })
		await add('Iced', { labels: ['billing', 'ideas'] })
		await add('Shipped', { state: 'accepted', labels: ['done'] })

		const { epics } = Epics.parse(okOf(await runTool(listEpics, { projectId }, me)))
		expect(epics).toEqual([
			{ name: 'billing', projectedDate: dayFromNow(13), icebox: 1 },
			{ name: 'ideas', projectedDate: null, icebox: 1 },
			{ name: 'done', projectedDate: null, icebox: 0 },
			{ name: 'empty', projectedDate: null, icebox: 0 },
		])
	})
})
