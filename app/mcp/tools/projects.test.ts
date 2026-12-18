import type { PrismaClient } from '@prisma/client'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { z } from 'zod'
import { createTestDb } from '~/test/d1'
import { errorOf, mcpContext, okOf, runTool } from '~/test/mcp'
import type { McpContext } from '../types'
import { createProject } from './createProject'
import { listProjects } from './listProjects'
import { updateProject } from './updateProject'

let prisma: PrismaClient
let dispose: () => Promise<void>
let me: McpContext
let other: McpContext

beforeAll(async () => {
	const db = await createTestDb()
	prisma = db.prisma
	dispose = db.dispose
	const [a, b] = await Promise.all([
		prisma.user.create({ data: { email: 'me@example.com', password: 'x' } }),
		prisma.user.create({ data: { email: 'other@example.com', password: 'x' } }),
	])
	me = await mcpContext(prisma, a)
	other = await mcpContext(prisma, b)
})

afterAll(async () => {
	await prisma.$disconnect()
	await dispose()
})

const strict = (raw: Record<string, unknown>, tool = createProject) => z.object(tool.inputSchema).strict().safeParse(raw).success

describe('create_project', () => {
	it('creates a private project with the board defaults', async () => {
		const project = okOf(await runTool(createProject, { name: 'opentracker' }, me))
		expect(project).toMatchObject({ name: 'opentracker', isPublic: false, velocity: 10, iterationLengthDays: 7 })
		expect(project.url).toBe(`http://localhost/tracker/${project.id}`)
		const row = await prisma.project.findUniqueOrThrow({ where: { id: String(project.id) } })
		expect(row.userId).toBe(me.user.id)
	})

	it('takes iteration length, velocity and isPublic', async () => {
		const project = okOf(
			await runTool(createProject, { name: 'Public one', iterationLengthDays: 14, velocity: 6, isPublic: true }, me),
		)
		expect(project).toMatchObject({ isPublic: true, velocity: 6, iterationLengthDays: 14 })
	})

	it('validates its arguments', () => {
		expect(strict({ name: '' })).toBe(false)
		expect(strict({ name: 'x', iterationLengthDays: 0 })).toBe(false)
		expect(strict({ name: 'x', iterationLengthDays: 31 })).toBe(false)
		expect(strict({ name: 'x', velocity: 101 })).toBe(false)
		expect(strict({ name: 'x', userId: 'someone' })).toBe(false)
	})
})

describe('list_projects', () => {
	it('lists more projects than one D1 statement can bind', async () => {
		const many = await mcpContext(prisma, await prisma.user.create({ data: { email: 'many@example.com', password: 'x' } }))
		for (let i = 0; i < 130; i++) okOf(await runTool(createProject, { name: `Project ${i}` }, many))
		expect(okOf(await runTool(listProjects, {}, many)).totalCount).toBe(130)
	}, 30_000)
})

describe('update_project', () => {
	it('renames and toggles public, and list_projects reports it', async () => {
		const created = okOf(await runTool(createProject, { name: 'Draft' }, me))
		const projectId = String(created.id)
		expect(okOf(await runTool(updateProject, { projectId, isPublic: true }, me))).toMatchObject({ name: 'Draft', isPublic: true })
		expect(okOf(await runTool(updateProject, { projectId, name: 'Final' }, me))).toMatchObject({ name: 'Final', isPublic: true })
		expect(okOf(await runTool(updateProject, { projectId, isPublic: false }, me))).toMatchObject({ isPublic: false })

		const listed = z
			.object({ projects: z.array(z.object({ id: z.string(), isPublic: z.boolean() })) })
			.parse(okOf(await runTool(listProjects, {}, me)))
		expect(listed.projects.find(p => p.id === projectId)?.isPublic).toBe(false)
	})

	it("refuses an empty patch and another user's project", async () => {
		const created = okOf(await runTool(createProject, { name: 'Mine' }, me))
		const projectId = String(created.id)
		expect(errorOf(await runTool(updateProject, { projectId }, me))).toContain('Nothing to update')
		expect(errorOf(await runTool(updateProject, { projectId, isPublic: true }, other))).toContain('not found')
		expect((await prisma.project.findUniqueOrThrow({ where: { id: projectId } })).isPublic).toBe(false)
	})
})
