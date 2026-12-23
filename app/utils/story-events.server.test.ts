import type { PrismaClient } from '@prisma/client'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createTestDb } from '~/test/d1'
import { mcpContext, okOf, runTool } from '~/test/mcp'
import { agentActor } from '~/mcp/access'
import { createStory as createStoryTool } from '~/mcp/tools/createStory'
import { getStory } from '~/mcp/tools/getStory'
import { nextStory } from '~/mcp/tools/nextStory'
import { updateStory as updateStoryTool } from '~/mcp/tools/updateStory'
import type { McpContext } from '~/mcp/types'
import { renameApiKey } from './api-key-create.server'
import { ownerMembership } from './members.server'
import { moveStory } from './move-story.server'
import { canRevert, historyEntries, userActor, type Actor, type CurrentValues, type NamedEvent } from './story-events.server'
import { revertStoryEvent } from './story-revert.server'
import { applyStoryState } from './story-state'
import { createTrackerDb, type NewStory } from './tracker-db.server'

let prisma: PrismaClient
let dispose: () => Promise<void>
let owner: { id: string; email: string }
let me: Actor
let agent: McpContext

beforeAll(async () => {
	const db = await createTestDb()
	prisma = db.prisma
	dispose = db.dispose
	owner = await prisma.user.create({ data: { email: 'will@example.com', password: 'x' }, select: { id: true, email: true } })
	me = userActor(owner)
	agent = await mcpContext(prisma, owner, 'claude-laptop')
})

afterAll(async () => {
	await prisma.$disconnect()
	await dispose()
})

async function project(name: string): Promise<string> {
	return (await prisma.project.create({ data: { name, userId: owner.id, members: ownerMembership(owner.id) } })).id
}

const draft = (title: string, overrides: Partial<NewStory> = {}): NewStory => ({
	title,
	description: '',
	type: 'feature',
	state: 'unstarted',
	points: null,
	priority: false,
	iteration: 1,
	deadline: null,
	labels: [],
	...overrides,
})

/** Oldest first, as the fields that matter to a reader. */
async function events(storyId: string) {
	const rows = await prisma.storyEvent.findMany({
		where: { storyId },
		orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
		select: { field: true, oldValue: true, newValue: true, actorLabel: true },
	})
	return rows
}

describe('story history', () => {
	it('records creation and each changed field, never an unchanged one', async () => {
		const db = createTrackerDb(prisma, await project('Fields'), { actor: me })
		const story = await db.createStory(draft('Checkout'))
		await db.updateStory(story.id, { title: 'Checkout', points: 2 })
		await db.updateStory(story.id, { points: 4, blockedReason: 'Waiting on keys', proofUrl: 'https://example.com/pr/1' })
		await db.updateStory(story.id, { type: 'bug', blockedReason: null })

		expect(await events(story.id)).toEqual([
			{ field: 'created', oldValue: null, newValue: 'Checkout', actorLabel: 'will@example.com' },
			{ field: 'points', oldValue: null, newValue: '2', actorLabel: 'will@example.com' },
			{ field: 'points', oldValue: '2', newValue: '4', actorLabel: 'will@example.com' },
			{ field: 'blockedReason', oldValue: null, newValue: 'Waiting on keys', actorLabel: 'will@example.com' },
			{ field: 'proofUrl', oldValue: null, newValue: 'https://example.com/pr/1', actorLabel: 'will@example.com' },
			{ field: 'type', oldValue: 'feature', newValue: 'bug', actorLabel: 'will@example.com' },
			{ field: 'blockedReason', oldValue: 'Waiting on keys', newValue: null, actorLabel: 'will@example.com' },
		])
	})

	it('records a task tick as the full description before and after', async () => {
		const db = createTrackerDb(prisma, await project('Ticks'), { actor: me })
		const story = await db.createStory(draft('Tasks', { description: '- [ ] One\n- [ ] Two' }))
		await db.toggleTask(story.id, 1, true, 'Two')
		expect((await events(story.id)).at(-1)).toEqual({
			field: 'description',
			oldValue: '- [ ] One\n- [ ] Two',
			newValue: '- [ ] One\n- [x] Two',
			actorLabel: 'will@example.com',
		})
	})

	it('records state transitions, priority and labels added or removed', async () => {
		const db = createTrackerDb(prisma, await project('States'), { actor: me })
		const story = await db.createStory(draft('Flow'))
		await applyStoryState(db, story.id, story, 'started')
		await applyStoryState(db, story.id, { state: 'started', iteration: 1 }, 'finished')
		await db.togglePriority(story.id)
		const ui = await db.findOrCreateLabel('ui')
		await db.addLabelToStory(story.id, ui.id)
		await db.addLabelToStory(story.id, ui.id)
		await db.removeLabelFromStory(story.id, ui.id)
		await db.removeLabelFromStory(story.id, ui.id)
		// A full label set replace records each difference
		const api = await db.findOrCreateLabel('api')
		await db.updateStory(story.id, { labels: [ui, api] })
		await db.updateStory(story.id, { labels: [api] })

		expect((await events(story.id)).slice(1).map(e => [e.field, e.oldValue, e.newValue])).toEqual([
			['state', 'unstarted', 'started'],
			// Starting it with no owners made the starter its owner
			['owner', null, 'will@example.com'],
			['state', 'started', 'finished'],
			['priority', 'false', 'true'],
			['label', null, 'ui'],
			['label', 'ui', null],
			['label', null, 'ui'],
			['label', null, 'api'],
			['label', 'ui', null],
		])
	})

	it('names the API key for MCP writes, including a claim by next_story', async () => {
		const projectId = await project('Agent')
		const created = okOf(await runTool(createStoryTool, { projectId, title: 'Agent work', state: 'unstarted' }, agent))
		const storyId = String(created.id)
		await runTool(nextStory, { projectId }, agent)
		await runTool(updateStoryTool, { projectId, storyId, state: 'finished', points: 2 }, agent)

		expect((await events(storyId)).map(e => [e.field, e.newValue, e.actorLabel])).toEqual([
			['created', 'Agent work', 'claude-laptop'],
			['state', 'started', 'claude-laptop'],
			['owner', 'will@example.com', 'claude-laptop'],
			['points', '2', 'claude-laptop'],
			['state', 'finished', 'claude-laptop'],
		])
	})

	it("shows a renamed key's new name on its past changes, and the recorded name once it is revoked", async () => {
		const projectId = await project('Renamed')
		const bot = await mcpContext(prisma, owner, 'Claude Code 2')
		const created = okOf(await runTool(createStoryTool, { projectId, title: 'Named', state: 'started' }, bot))
		const storyId = String(created.id)
		const db = createTrackerDb(prisma, projectId)
		const actors = async () => new Set((await db.getStoryHistory(storyId, 20)).map(e => e.actorLabel))

		await renameApiKey(prisma, owner.id, bot.user.apiKey.id, 'Mac mini')
		expect(await actors()).toEqual(new Set(['Mac mini']))
		expect((await db.getStoryById(storyId))?.startedBy).toBe('Mac mini')
		await prisma.apiKey.delete({ where: { id: bot.user.apiKey.id } })
		expect(await actors()).toEqual(new Set(['Claude Code 2']))
	})

	it('records a move between projects once, with both project names', async () => {
		const [from, to] = await Promise.all([project('Alpha'), project('Beta')])
		const db = createTrackerDb(prisma, from, { actor: me })
		const started = await db.createStory(draft('Moving'))
		await applyStoryState(db, started.id, started, 'started')
		const unstarted = await db.createStory(draft('Parked'))

		await moveStory(prisma, started.id, from, to, agentActor(agent))
		await moveStory(prisma, unstarted.id, from, to, agentActor(agent))

		// Created, started and owned, then moved
		expect((await events(started.id)).slice(3)).toEqual([
			{ field: 'project', oldValue: 'Alpha', newValue: 'Beta', actorLabel: 'claude-laptop' },
		])
		expect((await events(unstarted.id)).slice(1)).toEqual([
			{ field: 'project', oldValue: 'Alpha', newValue: 'Beta', actorLabel: 'claude-laptop' },
			{ field: 'state', oldValue: 'unstarted', newValue: 'unscheduled', actorLabel: 'claude-laptop' },
		])
		// Its whole history now belongs to the project it is in
		const projects = await prisma.storyEvent.findMany({ where: { storyId: started.id }, select: { projectId: true } })
		expect(new Set(projects.map(e => e.projectId))).toEqual(new Set([to]))
	})

	it('get_story returns the newest 20 changes, newest first', async () => {
		const projectId = await project('Get')
		const db = createTrackerDb(prisma, projectId, { actor: me })
		const story = await db.createStory(draft('Many'))
		for (let i = 1; i <= 22; i++) await db.updateStory(story.id, { title: `Many ${i}` })
		const result = okOf(await runTool(getStory, { projectId, storyId: story.id }, agent))
		const history = result.history
		expect(Array.isArray(history) && history.length).toBe(20)
		expect(Array.isArray(history) && history[0]).toMatchObject({
			field: 'title',
			oldValue: 'Many 21',
			newValue: 'Many 22',
			actor: 'will',
		})
	})
})

describe('revert', () => {
	async function lastEventId(storyId: string): Promise<string> {
		const event = await prisma.storyEvent.findFirstOrThrow({
			where: { storyId },
			orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
			select: { id: true },
		})
		return event.id
	}

	it('sets the field back and records the revert as a new change', async () => {
		const db = createTrackerDb(prisma, await project('Revert'), { actor: me })
		const story = await db.createStory(draft('Revert me', { points: 2 }))
		const agentDb = createTrackerDb(prisma, (await prisma.story.findUniqueOrThrow({ where: { id: story.id } })).projectId, {
			actor: agentActor(agent),
		})
		await agentDb.updateStory(story.id, { points: 4 })
		const pointsChange = await lastEventId(story.id)

		expect(await revertStoryEvent(db, pointsChange)).toEqual({ ok: true })
		expect((await db.getStoryById(story.id))?.points).toBe(2)
		expect((await events(story.id)).at(-1)).toEqual({
			field: 'points',
			oldValue: '4',
			newValue: '2',
			actorLabel: 'will@example.com',
		})
		// Nothing left to undo
		expect(await revertStoryEvent(db, pointsChange)).toMatchObject({ status: 409 })
	})

	it("keeps a reverted estimate on the project's scale as it is now", async () => {
		const projectId = await project('Rescaled')
		const db = createTrackerDb(prisma, projectId, { actor: me })
		const story = await db.createStory(draft('Rescale me', { points: 8 }))
		await db.updateStory(story.id, { points: 0 })
		await db.updateStory(story.id, { points: 2 })
		const [, toTwo] = (
			await prisma.storyEvent.findMany({ where: { storyId: story.id, field: 'points' }, orderBy: { createdAt: 'asc' } })
		).map(e => e.id)
		// 0 is a real estimate
		expect(await revertStoryEvent(db, toTwo)).toEqual({ ok: true })
		expect((await db.getStoryById(story.id))?.points).toBe(0)

		await prisma.project.update({ where: { id: projectId }, data: { pointScale: 'linear' } })
		const toZero = await prisma.storyEvent.findFirstOrThrow({ where: { storyId: story.id, field: 'points', oldValue: '8' } })
		expect(await revertStoryEvent(db, toZero.id)).toMatchObject({ status: 409, error: expect.stringContaining('0, 1, 2, 3') })
		expect((await db.getStoryById(story.id))?.points).toBe(0)
	})

	it("drops points when a revert brings back a type the project doesn't estimate", async () => {
		const db = createTrackerDb(prisma, await project('Back to a bug'), { actor: me })
		const story = await db.createStory(draft('Was a bug', { type: 'bug' }))
		await db.updateStory(story.id, { type: 'feature' })
		const change = await lastEventId(story.id)
		await db.updateStory(story.id, { points: 4 })
		expect(await revertStoryEvent(db, change)).toEqual({ ok: true })
		expect(await db.getStoryById(story.id)).toMatchObject({ type: 'bug', points: null })
	})

	it('reverts a state change through the transition path, and a label change', async () => {
		const db = createTrackerDb(prisma, await project('Revert state'), { actor: me })
		const story = await db.createStory(draft('Finish me'))
		await applyStoryState(db, story.id, story, 'started')
		await applyStoryState(db, story.id, { state: 'started', iteration: 1 }, 'finished')
		expect(await revertStoryEvent(db, await lastEventId(story.id))).toEqual({ ok: true })
		const reverted = await db.getStoryById(story.id)
		expect(reverted?.state).toBe('started')
		expect(reverted?.startedAt).not.toBeNull()

		const ui = await db.findOrCreateLabel('ui')
		await db.addLabelToStory(story.id, ui.id)
		await revertStoryEvent(db, await lastEventId(story.id))
		expect((await db.getStoryById(story.id))?.labels).toEqual([])
		await revertStoryEvent(db, await lastEventId(story.id))
		expect((await db.getStoryById(story.id))?.labels.map(l => l.name)).toEqual(['ui'])
	})

	it('does not bring back a label deleted since it was removed', async () => {
		const db = createTrackerDb(prisma, await project('Deleted label'), { actor: me })
		const story = await db.createStory(draft('Tagged'))
		const old = await db.findOrCreateLabel('legacy')
		await db.addLabelToStory(story.id, old.id)
		await db.removeLabelFromStory(story.id, old.id)
		const removal = await lastEventId(story.id)
		await prisma.label.delete({ where: { id: old.id } })

		expect(await revertStoryEvent(db, removal)).toMatchObject({ status: 409, error: expect.stringContaining('no longer exists') })
		expect(await db.getAllLabels()).toEqual([])
		expect((await db.getStoryById(story.id))?.labels).toEqual([])
	})

	it('refuses an old value an edit would refuse, such as one from a crafted import', async () => {
		const projectId = await project('Crafted')
		const db = createTrackerDb(prisma, projectId, { actor: me })
		const story = await db.createStory(draft('Release', { type: 'release' }))
		const revertTo = async (field: string, oldValue: string) => {
			const row = { projectId, storyId: story.id, actorLabel: 'import', field, oldValue, newValue: null }
			return revertStoryEvent(db, (await prisma.storyEvent.create({ data: row, select: { id: true } })).id)
		}
		expect(await revertTo('proofUrl', 'javascript:alert(1)')).toMatchObject({ status: 400 })
		expect(await revertTo('deadline', 'next week')).toMatchObject({ status: 400 })
		expect(await revertTo('blockedReason', 'x'.repeat(5000))).toMatchObject({ status: 400 })
		expect(await db.getStoryById(story.id)).toMatchObject({ proofUrl: null, deadline: null, blockedReason: null })

		expect(await revertTo('proofUrl', 'https://example.com/pr/1')).toEqual({ ok: true })
		expect(await revertTo('deadline', '2027-01-31')).toEqual({ ok: true })
		expect(await db.getStoryById(story.id)).toMatchObject({ proofUrl: 'https://example.com/pr/1', deadline: '2027-01-31' })
	})

	it('refuses a change from another project', async () => {
		const db = createTrackerDb(prisma, await project('Mine'), { actor: me })
		const story = await db.createStory(draft('Private'))
		await db.updateStory(story.id, { title: 'Private 2' })
		const elsewhere = createTrackerDb(prisma, await project('Elsewhere'), { actor: me })
		expect(await revertStoryEvent(elsewhere, await lastEventId(story.id))).toMatchObject({ status: 404 })
	})
})

describe('historyEntries', () => {
	const now: CurrentValues = {
		title: 'T',
		description: '',
		type: 'release',
		points: null,
		priority: false,
		deadline: null,
		blockedReason: null,
		proofUrl: null,
		state: 'started',
		labels: ['ui'],
	}
	const at = new Date('2026-12-18T00:00:00Z')
	const base = { createdAt: at, oldValue: null, newValue: null }
	const will = { email: 'will@example.com', name: null }
	const events: NamedEvent[] = [
		{
			...base,
			person: will,
			id: '1',
			field: 'state',
			oldValue: 'unstarted',
			newValue: 'started',
			actorUserId: 'u1',
			actorKeyId: 'k1',
			actorLabel: 'will@example.com',
		},
		{
			...base,
			person: will,
			id: '2',
			field: 'points',
			oldValue: '2',
			newValue: null,
			actorUserId: 'u1',
			actorKeyId: null,
			actorLabel: 'will@example.com',
		},
		{
			...base,
			person: { email: 'pip@example.com', name: 'Zoe Quinn' },
			id: '3',
			field: 'project',
			oldValue: 'Secret',
			newValue: 'Public',
			actorUserId: 'u2',
			actorKeyId: null,
			actorLabel: 'pip@example.com',
		},
		{
			...base,
			person: null,
			id: '4',
			field: 'created',
			newValue: 'T',
			actorUserId: null,
			actorKeyId: null,
			actorLabel: 'import',
		},
	]
	const names = new Map([['pip@example.com', 'Zoe Quinn']])

	const roles = new Map([
		['u1', 'owner'],
		['u2', 'member'],
	] as const)

	it('shows owners key names and people, and offers revert only where it changes something', () => {
		const entries = historyEntries(events, { access: 'owner', userId: 'u1', roles, names, canEdit: true }, now)
		expect(entries.map(e => [e.actor, e.actorKind, e.revertible])).toEqual([
			['will', 'agent', true],
			['You', 'you', false],
			['Zoe Quinn', 'person', false],
			['Pivotal import', 'import', false],
		])
		expect(entries[2].oldValue).toBe('Secret')
	})

	it('never shows the public an email, a key name or another project; it sees each person’s role', () => {
		const entries = historyEntries(events, { access: 'public', userId: null, roles, names, canEdit: false }, now)
		expect(entries.map(e => e.actor)).toEqual(['Agent', 'Owner', 'Member', 'Pivotal import'])
		expect(entries.every(e => !e.revertible)).toBe(true)
		expect(entries[2]).toMatchObject({ oldValue: null, newValue: null })
		expect(JSON.stringify(entries)).not.toMatch(/@|Zoe|will/)
		const gone = historyEntries(events, { access: 'public', userId: null, roles: new Map(), names, canEdit: false }, now)
		expect(gone[1].actor).toBe('Someone')
	})

	it('shows an invited viewer names, keys and values, but no revert', () => {
		const entries = historyEntries(events, { access: 'viewer', userId: 'u3', roles, names, canEdit: false }, now)
		expect(entries.map(e => [e.person, e.actor])).toEqual([
			['will', 'will'],
			[null, 'will'],
			[null, 'Zoe Quinn'],
			[null, 'Pivotal import'],
		])
		expect(entries[2]).toMatchObject({ oldValue: 'Secret', newValue: 'Public', valuesHidden: false })
		expect(entries.every(e => !e.revertible)).toBe(true)
	})

	it('a label revert depends on whether the story still has it', () => {
		expect(canRevert({ field: 'label', oldValue: null, newValue: 'ui' }, now)).toBe(true)
		expect(canRevert({ field: 'label', oldValue: 'ui', newValue: null }, now)).toBe(false)
		expect(canRevert({ field: 'created', oldValue: null, newValue: 'T' }, now)).toBe(false)
	})
})
