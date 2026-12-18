import type { PrismaClient } from '@prisma/client'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { z } from 'zod'
import { createTestDb } from '~/test/d1'
import { errorOf, mcpContext, okOf, runTool } from '~/test/mcp'
import type { McpContext } from '../types'
import { createProject } from './createProject'
import { createStory } from './createStory'
import { listProjects } from './listProjects'
import { updateStory } from './updateStory'

let prisma: PrismaClient
let dispose: () => Promise<void>
let me: McpContext

beforeAll(async () => {
	const db = await createTestDb()
	prisma = db.prisma
	dispose = db.dispose
	me = await mcpContext(prisma, await prisma.user.create({ data: { email: 'points@example.com', password: 'x' } }))
})

afterAll(async () => {
	await prisma.$disconnect()
	await dispose()
})

async function project(name: string, settings: { pointScale: string; estimateBugsAndChores?: boolean }) {
	const projectId = String(okOf(await runTool(createProject, { name }, me)).id)
	await prisma.project.update({ where: { id: projectId }, data: settings })
	return projectId
}

describe("points follow the project's scale", () => {
	it('takes Fibonacci values on a Fibonacci project and refuses the rest', async () => {
		const projectId = await project('Fib', { pointScale: 'fibonacci' })
		expect(okOf(await runTool(createStory, { projectId, title: 'Five', points: 5 }, me))).toMatchObject({ points: 5 })
		expect(okOf(await runTool(createStory, { projectId, title: 'Zero', points: 0 }, me))).toMatchObject({ points: 0 })
		expect(errorOf(await runTool(createStory, { projectId, title: 'Four', points: 4 }, me))).toContain('0, 1, 2, 3, 5, 8')

		const story = okOf(await runTool(createStory, { projectId, title: 'Later' }, me))
		const storyId = String(story.id)
		expect(okOf(await runTool(updateStory, { projectId, storyId, points: 3 }, me))).toMatchObject({ points: 3 })
		expect(errorOf(await runTool(updateStory, { projectId, storyId, points: 4 }, me))).toContain('fibonacci scale')
	})

	it('takes 4 on powers of 2 but not 3', async () => {
		const projectId = await project('Powers', { pointScale: 'powers' })
		expect(okOf(await runTool(createStory, { projectId, title: 'Four', points: 4 }, me))).toMatchObject({ points: 4 })
		expect(errorOf(await runTool(createStory, { projectId, title: 'Three', points: 3 }, me))).toContain('0, 1, 2, 4, 8')
	})

	it('refuses points on bugs and chores unless the project estimates them, and drops them on a switch to bug', async () => {
		const off = await project('No bug points', { pointScale: 'linear' })
		expect(errorOf(await runTool(createStory, { projectId: off, title: 'Bug', type: 'bug', points: 1 }, me))).toContain(
			"doesn't estimate bugs",
		)
		const feature = okOf(await runTool(createStory, { projectId: off, title: 'Was a feature', points: 2 }, me))
		expect(okOf(await runTool(updateStory, { projectId: off, storyId: String(feature.id), type: 'chore' }, me))).toMatchObject({
			type: 'chore',
			points: null,
		})

		const on = await project('Bug points', { pointScale: 'linear', estimateBugsAndChores: true })
		expect(okOf(await runTool(createStory, { projectId: on, title: 'Bug', type: 'bug', points: 3 }, me))).toMatchObject({
			points: 3,
		})
	})

	it('list_projects names the scale and its values', async () => {
		const projectId = await project('Listed', { pointScale: 'fibonacci', estimateBugsAndChores: true })
		const { projects } = z
			.object({ projects: z.array(z.record(z.string(), z.unknown())) })
			.parse(okOf(await runTool(listProjects, {}, me)))
		expect(projects.find(p => p.id === projectId)).toMatchObject({
			pointScale: 'fibonacci',
			pointValues: [0, 1, 2, 3, 5, 8],
			estimateBugsAndChores: true,
		})
	})
})
