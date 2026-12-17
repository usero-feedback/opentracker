import type { PrismaClient } from '@prisma/client'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { z } from 'zod'
import { createTestDb } from '~/test/d1'
import { errorOf, mcpContext, okOf, runTool } from '~/test/mcp'
import { movePlacement } from '~/utils/move-story.server'
import type { McpContext } from '../types'
import { addComment } from './addComment'
import { createLabel } from './createLabel'
import { createProject } from './createProject'
import { createStory } from './createStory'
import { getStory } from './getStory'
import { moveStory } from './moveStory'
import { updateStory } from './updateStory'

let prisma: PrismaClient
let dispose: () => Promise<void>
let me: McpContext
let other: McpContext

const StoryOut = z.object({
	id: z.string(),
	number: z.number(),
	state: z.string(),
	iteration: z.number().nullable(),
	acceptedAt: z.string().nullable(),
	labels: z.array(z.string()),
	commentCount: z.number(),
	url: z.string(),
})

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

async function project(ctx: McpContext, name: string): Promise<string> {
	return String(okOf(await runTool(createProject, { name }, ctx)).id)
}

async function story(projectId: string, raw: Record<string, unknown>) {
	return StoryOut.parse(okOf(await runTool(createStory, { projectId, ...raw }, me)))
}

describe('movePlacement', () => {
	const at = new Date('2026-01-02T00:00:00Z')
	it('keeps work in flight, keeps accepted work done, sends the rest to the icebox', () => {
		expect(movePlacement({ state: 'unscheduled', acceptedAt: null })).toEqual({ column: 'icebox' })
		expect(movePlacement({ state: 'unstarted', acceptedAt: null })).toEqual({ column: 'icebox' })
		for (const state of ['started', 'finished', 'delivered', 'rejected'] as const) {
			expect(movePlacement({ state, acceptedAt: null })).toEqual({ column: 'current', state })
		}
		expect(movePlacement({ state: 'accepted', acceptedAt: at })).toEqual({ column: 'done', acceptedAt: at })
		expect(movePlacement({ state: 'accepted', acceptedAt: null }, at)).toEqual({ column: 'done', acceptedAt: at })
	})
})

describe('move_story', () => {
	it('moves a started story with its comments, renumbers it and matches or creates labels by name', async () => {
		const from = await project(me, 'Usero')
		const to = await project(me, 'opentracker')
		await Promise.all([
			runTool(createLabel, { projectId: from, name: 'ux', color: '#111111' }, me),
			runTool(createLabel, { projectId: from, name: 'mcp', color: '#222222' }, me),
			runTool(createLabel, { projectId: to, name: 'ux', color: '#333333' }, me),
		])
		await story(to, { title: 'Already here' })
		const moving = await story(from, { title: 'Public boards', state: 'started', labels: ['ux', 'mcp'], points: 2 })
		await runTool(addComment, { projectId: from, storyId: moving.id, content: 'Shipped abc123' }, me)
		await runTool(addComment, { projectId: from, storyId: moving.id, content: 'Second note' }, me)

		const moved = StoryOut.parse(okOf(await runTool(moveStory, { projectId: from, storyId: moving.id, toProjectId: to }, me)))
		expect(moved).toMatchObject({ id: moving.id, number: 2, state: 'started', iteration: 1, commentCount: 2 })
		expect(moved.labels.sort()).toEqual(['mcp', 'ux'])
		expect(moved.url).toBe(`http://localhost/tracker/${to}?story=2`)

		const targetLabels = await prisma.label.findMany({ where: { projectId: to }, orderBy: { name: 'asc' } })
		expect(targetLabels.map(l => [l.name, l.color])).toEqual([
			['mcp', '#222222'],
			['ux', '#333333'],
		])
		expect(errorOf(await runTool(getStory, { projectId: from, storyId: moving.id }, me))).toContain('not found')
		const full = z
			.object({ comments: z.array(z.object({ content: z.string() })) })
			.parse(okOf(await runTool(getStory, { projectId: to, storyId: moving.id }, me)))
		expect(full.comments.map(c => c.content)).toEqual(['Shipped abc123', 'Second note'])

		// The target's counter moved past the moved story, so the next create does not collide
		expect((await story(to, { title: 'Next' })).number).toBe(3)
	})

	it('keeps an accepted story accepted with its acceptance date', async () => {
		const from = await project(me, 'A')
		const to = await project(me, 'B')
		const created = await story(from, { title: 'Done thing', points: 4 })
		const accepted = StoryOut.parse(
			okOf(await runTool(updateStory, { projectId: from, storyId: created.id, state: 'accepted' }, me)),
		)
		const moved = StoryOut.parse(okOf(await runTool(moveStory, { projectId: from, storyId: created.id, toProjectId: to }, me)))
		expect(moved).toMatchObject({ state: 'accepted', acceptedAt: accepted.acceptedAt, number: 1 })
	})

	it('keeps who started a story and when, for started and finished work alike', async () => {
		const from = await project(me, 'Presence A')
		const to = await project(me, 'Presence B')
		const Presence = z.object({ startedAt: z.string().nullable(), startedBy: z.string().nullable(), state: z.string() })
		for (const state of ['started', 'finished']) {
			const created = Presence.extend({ id: z.string() }).parse(
				okOf(await runTool(createStory, { projectId: from, title: `In flight ${state}`, state: 'started' }, me)),
			)
			if (state === 'finished') await runTool(updateStory, { projectId: from, storyId: created.id, state }, me)
			await new Promise(resolve => setTimeout(resolve, 5))
			const moved = Presence.parse(okOf(await runTool(moveStory, { projectId: from, storyId: created.id, toProjectId: to }, me)))
			expect(moved).toEqual({ state, startedAt: created.startedAt, startedBy: 'test' })
		}
	})

	it('sends unstarted work to the target icebox', async () => {
		const from = await project(me, 'C')
		const to = await project(me, 'D')
		const created = await story(from, { title: 'Later', state: 'unstarted' })
		const moved = StoryOut.parse(okOf(await runTool(moveStory, { projectId: from, storyId: created.id, toProjectId: to }, me)))
		expect(moved).toMatchObject({ state: 'unscheduled', iteration: null })
	})

	it('places delivered work at the top of its group in the target, like the board would', async () => {
		const from = await project(me, 'E')
		const to = await project(me, 'F')
		await story(to, { title: 'Backlog item', state: 'unstarted' })
		const created = await story(from, { title: 'Ready for review', state: 'delivered' })
		await runTool(moveStory, { projectId: from, storyId: created.id, toProjectId: to }, me)
		const column = await prisma.story.findMany({
			where: { projectId: to },
			orderBy: { position: 'asc' },
			select: { title: true },
		})
		expect(column.map(s => s.title)).toEqual(['Ready for review', 'Backlog item'])
	})

	it("refuses another user's project, the same project and an unknown story", async () => {
		const mine = await project(me, 'Mine')
		const theirs = await project(other, 'Theirs')
		const created = await story(mine, { title: 'Stay put' })
		expect(errorOf(await runTool(moveStory, { projectId: mine, storyId: created.id, toProjectId: theirs }, me))).toContain(
			'not found',
		)
		expect(errorOf(await runTool(moveStory, { projectId: mine, storyId: created.id, toProjectId: mine }, me))).toContain(
			'already in that project',
		)
		expect(errorOf(await runTool(moveStory, { projectId: mine, storyId: 'nope', toProjectId: theirs }, other))).toContain(
			'not found',
		)
		const another = await project(me, 'Another')
		expect(errorOf(await runTool(moveStory, { projectId: mine, storyId: 'nope', toProjectId: another }, me))).toContain(
			'Story nope not found',
		)
		expect((await prisma.story.findUniqueOrThrow({ where: { id: created.id } })).projectId).toBe(mine)
	})
})
