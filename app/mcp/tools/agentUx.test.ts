import type { PrismaClient } from '@prisma/client'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createTestDb } from '~/test/d1'
import { errorOf, mcpContext, okOf, runTool } from '~/test/mcp'
import { applyStoryState } from '~/utils/story-state'
import { createTrackerDb } from '~/utils/tracker-db.server'
import type { McpContext } from '../types'
import { addComment } from './addComment'
import { createProject } from './createProject'
import { createStory } from './createStory'
import { getStory } from './getStory'
import { listStories } from './listStories'
import { nextStory } from './nextStory'
import { updateStory } from './updateStory'

let prisma: PrismaClient
let dispose: () => Promise<void>
let me: McpContext
let emailKey: McpContext

beforeAll(async () => {
	const db = await createTestDb()
	prisma = db.prisma
	dispose = db.dispose
	const user = await prisma.user.create({ data: { email: 'me@example.com', password: 'x' } })
	me = await mcpContext(prisma, user, 'claude-laptop')
	emailKey = await mcpContext(prisma, user, 'will@example.com')
})

afterAll(async () => {
	await prisma.$disconnect()
	await dispose()
})

async function project(): Promise<string> {
	return String(okOf(await runTool(createProject, { name: 'Agent UX' }, me)).id)
}

async function create(projectId: string, state: string, ctx = me) {
	return okOf(await runTool(createStory, { projectId, title: `A ${state} story`, state }, ctx))
}

async function update(projectId: string, storyId: string, args: Record<string, unknown>, ctx = me) {
	return okOf(await runTool(updateStory, { projectId, storyId, ...args }, ctx))
}

describe('who started a story', () => {
	it('create_story into started records the key name and when', async () => {
		const p = await project()
		const before = Date.now()
		const story = await create(p, 'started')
		expect(story.startedBy).toBe('claude-laptop')
		expect(new Date(String(story.startedAt)).getTime()).toBeGreaterThanOrEqual(before - 1000)
	})

	it('the board also gets the key owner, who follows a new email, a renamed key and leaving the project; a revoked key clears both', async () => {
		const p = await project()
		const pip = await prisma.user.create({ data: { email: 'pip@example.com', password: 'x' } })
		await prisma.projectMember.create({ data: { projectId: p, userId: pip.id, role: 'member' } })
		const pipsAgent = await mcpContext(prisma, pip, 'Codex')
		const story = await create(p, 'started', pipsAgent)
		expect(story).not.toHaveProperty('startedByPerson')
		const names = async () => {
			const [card] = (await createTrackerDb(prisma, p).getBoardStories()).current
			return [card.startedByPerson, card.startedBy]
		}
		expect(await names()).toEqual(['pip', 'Codex'])

		await prisma.user.update({ where: { id: pip.id }, data: { email: 'pip.smith@example.com' } })
		await prisma.apiKey.update({ where: { id: pipsAgent.user.apiKey.id }, data: { name: 'studio mac' } })
		await prisma.projectMember.deleteMany({ where: { projectId: p, userId: pip.id } })
		expect(await names()).toEqual(['pip.smith', 'studio mac'])

		await prisma.apiKey.delete({ where: { id: pipsAgent.user.apiKey.id } })
		expect(await names()).toEqual([null, null])
	})

	it('shows only the part before @ for a key named like an email', async () => {
		const p = await project()
		expect((await create(p, 'started', emailKey)).startedBy).toBe('will')
	})

	it('update_story to started stamps it, finishing keeps it, back to unstarted or the icebox clears it', async () => {
		const p = await project()
		const id = String((await create(p, 'unstarted')).id)
		const started = await update(p, id, { state: 'started' })
		expect(started.startedBy).toBe('claude-laptop')
		const finished = await update(p, id, { state: 'finished' })
		expect(finished.startedBy).toBe('claude-laptop')
		expect(finished.startedAt).toBe(started.startedAt)
		const unstarted = await update(p, id, { state: 'unstarted' })
		expect(unstarted.startedAt).toBeNull()
		expect(unstarted.startedBy).toBeNull()

		await update(p, id, { state: 'started' })
		const iced = await update(p, id, { state: 'unscheduled' })
		expect(iced.startedAt).toBeNull()
		expect(iced.startedBy).toBeNull()
	})

	it('a person starting on the board records the time and no key, replacing an agent start', async () => {
		const p = await project()
		const id = String((await create(p, 'rejected')).id)
		const board = createTrackerDb(prisma, p)
		await applyStoryState(board, id, { state: 'rejected', iteration: 1 }, 'started')
		const story = okOf(await runTool(getStory, { projectId: p, storyId: id }, me))
		expect(story.startedBy).toBeNull()
		expect(story.startedAt).not.toBeNull()
	})

	it('next_story claims under the key and list_stories returns it', async () => {
		const p = await project()
		await create(p, 'unstarted')
		const picked = okOf(await runTool(nextStory, { projectId: p }, me))
		expect(picked.story).toMatchObject({ state: 'started', startedBy: 'claude-laptop' })
		const listed = okOf(await runTool(listStories, { projectId: p, state: 'started' }, me))
		expect(listed.stories).toEqual([expect.objectContaining({ startedBy: 'claude-laptop' })])
	})

	it('deleting the key keeps the start time and drops the name', async () => {
		const user = await prisma.user.create({ data: { email: 'gone@example.com', password: 'x' } })
		const ctx = await mcpContext(prisma, user, 'temporary')
		const p = String(okOf(await runTool(createProject, { name: 'Gone' }, ctx)).id)
		const id = String((await create(p, 'started', ctx)).id)
		await prisma.apiKey.delete({ where: { id: ctx.user.apiKey.id } })
		const story = okOf(await runTool(getStory, { projectId: p, storyId: id }, ctx))
		expect(story.startedBy).toBeNull()
		expect(story.startedAt).not.toBeNull()
	})
})

describe('reject reason', () => {
	it('update_story rejected with a reason leaves a comment and returns rejectionReason', async () => {
		const p = await project()
		const id = String((await create(p, 'delivered')).id)
		const rejected = await update(p, id, { state: 'rejected', reason: '  Button is off screen on phones ' })
		expect(rejected.rejectionReason).toBe('Button is off screen on phones')
		const story = okOf(await runTool(getStory, { projectId: p, storyId: id }, me))
		expect(story.comments).toEqual([expect.objectContaining({ content: 'Rejected: Button is off screen on phones' })])
		expect(story.rejectionReason).toBe('Button is off screen on phones')

		const picked = okOf(await runTool(nextStory, { projectId: p }, me))
		expect(picked.story).toMatchObject({
			id,
			state: 'started',
			startedBy: 'claude-laptop',
			rejectionReason: 'Button is off screen on phones',
		})
	})

	it('next_story hands back the reason with a rejected story when peeking', async () => {
		const p = await project()
		const id = String((await create(p, 'delivered')).id)
		await update(p, id, { state: 'rejected', reason: 'Copy is wrong' })
		const picked = okOf(await runTool(nextStory, { projectId: p, start: false }, me))
		expect(picked.story).toMatchObject({ id, rejectionReason: 'Copy is wrong' })
	})

	it('list_stories returns the newest reason for each rejected story, and null where there is none', async () => {
		const p = await project()
		const twice = String((await create(p, 'delivered')).id)
		await update(p, twice, { state: 'rejected', reason: 'First pass' })
		await update(p, twice, { state: 'delivered' })
		await new Promise(resolve => setTimeout(resolve, 5))
		await update(p, twice, { state: 'rejected', reason: 'Still wrong on Safari' })
		const silent = String((await create(p, 'delivered')).id)
		await update(p, silent, { state: 'rejected' })
		await okOf(await runTool(addComment, { projectId: p, storyId: silent, content: 'Looks fine to me' }, me))

		const listed = okOf(await runTool(listStories, { projectId: p, state: 'rejected' }, me))
		expect(listed.stories).toEqual(
			expect.arrayContaining([
				expect.objectContaining({ id: twice, rejectionReason: 'Still wrong on Safari' }),
				expect.objectContaining({ id: silent, rejectionReason: null }),
			]),
		)
	})

	it('a reject without a reason leaves no comment, and a reason needs state rejected', async () => {
		const p = await project()
		const id = String((await create(p, 'delivered')).id)
		const rejected = await update(p, id, { state: 'rejected' })
		expect(rejected).toMatchObject({ rejectionReason: null, commentCount: 0 })
		expect(errorOf(await runTool(updateStory, { projectId: p, storyId: id, reason: 'x' }, me))).toContain('rejected')
	})
})

describe('proof link', () => {
	it('update_story sets and clears proofUrl, and refuses anything but http or https', async () => {
		const p = await project()
		const id = String((await create(p, 'started')).id)
		const url = 'https://github.com/acme/web/pull/42'
		const finished = await update(p, id, { state: 'finished', proofUrl: url })
		expect(finished).toMatchObject({ state: 'finished', proofUrl: url })
		expect((await update(p, id, { proofUrl: null })).proofUrl).toBeNull()
		expect(() => runTool(updateStory, { projectId: p, storyId: id, proofUrl: 'javascript:alert(1)' }, me)).toThrow()
		expect(() => runTool(updateStory, { projectId: p, storyId: id, proofUrl: 'ftp://example.com/x' }, me)).toThrow()
	})
})
