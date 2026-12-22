import type { PrismaClient } from '@prisma/client'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { z } from 'zod'
import { createTestDb } from '~/test/d1'
import { errorOf, mcpContext, okOf, runTool } from '~/test/mcp'
import { agentActor } from '../access'
import type { McpContext } from '../types'
import { createProject } from './createProject'
import { createStory } from './createStory'
import { claimStory, nextStory, pickNext } from './nextStory'
import { updateStory } from './updateStory'

let prisma: PrismaClient
let dispose: () => Promise<void>
let me: McpContext
let other: McpContext

const Picked = z.object({
	story: z.object({
		id: z.string(),
		title: z.string(),
		state: z.string(),
		labels: z.array(z.string()),
		comments: z.array(z.object({ content: z.string() })),
	}),
	previousState: z.string(),
	started: z.boolean(),
})
const Empty = z.object({
	story: z.null(),
	message: z.string(),
	counts: z.object({
		started: z.number(),
		finished: z.number(),
		delivered: z.number(),
		blocked: z.number(),
		ownedByOthers: z.number(),
		icebox: z.number(),
	}),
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

async function project(name: string): Promise<string> {
	return String(okOf(await runTool(createProject, { name }, me)).id)
}

// Creates through the MCP, then pins the board position so the order under test is explicit
async function story(projectId: string, title: string, state: string, position: number, type = 'feature'): Promise<string> {
	const id = String(okOf(await runTool(createStory, { projectId, title, state, type }, me)).id)
	await prisma.story.update({ where: { id }, data: { position } })
	return id
}

async function next(projectId: string, raw: Record<string, unknown> = {}) {
	return okOf(await runTool(nextStory, { projectId, ...raw }, me))
}

describe('next_story', () => {
	it('takes rejected work first with the review note on top, then unstarted, then reports nothing to pick up', async () => {
		const p = await project('Loop')
		await story(p, 'Iced', 'unscheduled', -20)
		await story(p, 'Release', 'unstarted', -10, 'release')
		await story(p, 'In flight', 'started', -3)
		await story(p, 'Done coding', 'finished', -2)
		await story(p, 'Awaiting review', 'delivered', -1)
		await story(p, 'Shipped', 'accepted', -4)
		await story(p, 'Fresh', 'unstarted', 0)
		const rejected = await story(p, 'Bounced', 'rejected', 5)
		await prisma.comment.create({ data: { storyId: rejected, content: 'Shipped it', createdAt: new Date('2026-01-01') } })
		await prisma.comment.create({
			data: { storyId: rejected, content: 'Button is off screen', createdAt: new Date('2026-01-02') },
		})

		const first = Picked.parse(await next(p))
		expect(first).toMatchObject({ previousState: 'rejected', started: true, story: { id: rejected, state: 'started' } })
		expect(first.story.comments.map(c => c.content)).toEqual(['Button is off screen', 'Shipped it'])

		const second = Picked.parse(await next(p))
		expect(second).toMatchObject({ previousState: 'unstarted', story: { title: 'Fresh', state: 'started' } })

		const empty = Empty.parse(await next(p))
		expect(empty.counts).toEqual({ started: 3, finished: 1, delivered: 1, blocked: 0, ownedByOthers: 0, icebox: 1 })
		expect(empty.message).toContain('Nothing to pick up: no rejected or unstarted stories')
		expect(empty.message).toContain('1 in the icebox')
	})

	it('follows board position, peeks without starting when start is false, and filters by type', async () => {
		const p = await project('Order')
		await story(p, 'Third', 'unstarted', 3)
		const top = await story(p, 'First', 'unstarted', 1)
		const bug = await story(p, 'Second', 'unstarted', 2, 'bug')

		const peek = Picked.parse(await next(p, { start: false }))
		expect(peek).toMatchObject({ started: false, previousState: 'unstarted', story: { id: top, state: 'unstarted' } })
		expect(Picked.parse(await next(p, { start: false })).story.id).toBe(top)

		expect(Picked.parse(await next(p, { type: 'bug' })).story).toMatchObject({ id: bug, state: 'started' })
		expect(Empty.parse(await next(p, { type: 'chore' })).message).toContain('unstarted chore stories')
		expect(Picked.parse(await next(p)).story.id).toBe(top)
		expect(Picked.parse(await next(p)).story.title).toBe('Third')
	})

	it('a claim only succeeds while the story is still in the picked state', async () => {
		const p = await project('Claim')
		const id = await story(p, 'Contested', 'unstarted', 0)
		const candidate = await pickNext(prisma, p, me.user.id, undefined, [])
		expect(candidate).toMatchObject({ id, state: 'unstarted', iteration: 1 })
		if (!candidate) return
		// Another agent starts it between the pick and the claim
		await runTool(updateStory, { projectId: p, storyId: id, state: 'started' }, me)
		expect(await claimStory(prisma, p, candidate, agentActor(me))).toBe(false)
		expect(await pickNext(prisma, p, me.user.id, undefined, [])).toBeNull()
	})

	it("leaves a teammate's stories alone, and takes unowned ones, your own and pairs you are in", async () => {
		const p = await project('Owned')
		await prisma.projectMember.create({ data: { projectId: p, userId: other.user.id, role: 'member' } })
		const own = (storyId: string, ...users: McpContext[]) =>
			prisma.storyOwner.createMany({ data: users.map(u => ({ storyId, userId: u.user.id })) })
		const theirs = await story(p, 'Theirs', 'unstarted', 0)
		await own(theirs, other)
		const theirRework = await story(p, 'Their rework', 'rejected', 0)
		await own(theirRework, other)
		const pair = await story(p, 'Pair', 'unstarted', 1)
		await own(pair, other, me)
		const mine = await story(p, 'Mine', 'unstarted', 2)
		await own(mine, me)
		const free = await story(p, 'Free', 'unstarted', 3)

		for (const id of [pair, mine, free]) expect(Picked.parse(await next(p)).story.id).toBe(id)
		const empty = Empty.parse(await next(p))
		expect(empty.counts).toMatchObject({ ownedByOthers: 2, blocked: 0 })
		expect(empty.message).toContain('every rejected or unstarted story is owned by someone else (2).')
		expect(Picked.parse(okOf(await runTool(nextStory, { projectId: p }, other))).story.id).toBe(theirRework)
	})

	it('a claim fails when a teammate took the story after it was picked', async () => {
		const p = await project('Taken')
		await prisma.projectMember.create({ data: { projectId: p, userId: other.user.id, role: 'member' } })
		const id = await story(p, 'Going', 'unstarted', 0)
		const candidate = await pickNext(prisma, p, me.user.id, undefined, [])
		if (!candidate) throw new Error('expected a candidate')
		await prisma.storyOwner.create({ data: { storyId: id, userId: other.user.id } })
		expect(await claimStory(prisma, p, candidate, agentActor(me))).toBe(false)
		expect((await prisma.story.findUniqueOrThrow({ where: { id }, select: { state: true } })).state).toBe('unstarted')
	})

	it('parallel calls never hand out the same story', async () => {
		const p = await project('Race')
		await Promise.all([0, 1, 2].map(i => story(p, `Story ${i}`, 'unstarted', i)))
		const results = await Promise.all(Array.from({ length: 5 }, () => next(p)))
		const picked = results.filter(r => r.story !== null).map(r => Picked.parse(r).story.id)
		expect(picked).toHaveLength(3)
		expect(new Set(picked).size).toBe(3)
		expect(results.filter(r => r.story === null)).toHaveLength(2)
		const states = await prisma.story.findMany({ where: { projectId: p }, select: { state: true } })
		expect(states.every(s => s.state === 'started')).toBe(true)
	})

	it('twenty agents starting at once each get a story, none of them an error', async () => {
		const p = await project('Burst')
		await Promise.all(Array.from({ length: 22 }, (_, i) => story(p, `Burst ${i}`, 'unstarted', i)))
		const results = await Promise.all(Array.from({ length: 20 }, () => next(p)))
		const picked = results.map(r => Picked.parse(r).story.id)
		expect(new Set(picked).size).toBe(20)
	}, 30_000)

	it('decides the icebox by state, so a scheduled story missing its iteration is still picked and repaired', async () => {
		const p = await project('Invariant')
		const iced = await story(p, 'Iced with an iteration', 'unscheduled', 0)
		await prisma.story.update({ where: { id: iced }, data: { iteration: 1 } })
		const orphan = await story(p, 'No iteration', 'unstarted', 1)
		await prisma.story.update({ where: { id: orphan }, data: { iteration: null } })

		expect(Picked.parse(await next(p)).story).toMatchObject({ id: orphan, state: 'started' })
		const repaired = await prisma.story.findUniqueOrThrow({ where: { id: orphan }, select: { iteration: true } })
		expect(repaired.iteration).not.toBeNull()
		expect(Empty.parse(await next(p)).counts.icebox).toBe(1)
	})

	it("refuses another user's project", async () => {
		const p = await project('Private')
		expect(errorOf(await runTool(nextStory, { projectId: p }, other))).toContain('not found')
	})
})
