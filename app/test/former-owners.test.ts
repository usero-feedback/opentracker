import type { PrismaClient } from '@prisma/client'
import type { AppLoadContext } from 'react-router'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { flushProjectChanges } from '~/live/notify.server'
import { myWork } from '~/mcp/tools/myWork'
import { nextStory } from '~/mcp/tools/nextStory'
import { updateStory } from '~/mcp/tools/updateStory'
import type { McpContext } from '~/mcp/types'
import { action as boardAction } from '~/routes/tracker.$projectId'
import { action as membersAction } from '~/routes/tracker.$projectId_.members'
import { loader as projectsLoader } from '~/routes/tracker._index'
import type { MemberRole } from '~/utils/board-access'
import { jsonToFormData } from '~/utils/deserialise'
import { dropFormerOwner } from '~/utils/former-owners.server'
import { removeMember } from '~/utils/members.server'
import { addOwner, replaceOwners } from '~/utils/owners.server'
import { recordRemovals, userActor } from '~/utils/story-events.server'
import { sendQueued } from '~/webhooks/deliver.server'
import { MAX_EVENTS } from '~/webhooks/queue.server'
import { createTestDb } from './d1'
import { sessionCookie, testContext } from './context'
import { mcpContext, okOf, runTool } from './mcp'

// The AWS SDK doesn't load under vitest; email is unconfigured here anyway
vi.mock('@aws-sdk/client-ses', () => ({ SESClient: class {}, SendEmailCommand: class {} }))

type User = { id: string; email: string }

let prisma: PrismaClient
let db: Awaited<ReturnType<typeof createTestDb>>['db']
let dispose: () => Promise<void>
let boss: User
let bob: User
let agent: McpContext
const pinged: string[] = []

beforeAll(async () => {
	const test = await createTestDb()
	prisma = test.prisma
	db = test.db
	dispose = test.dispose
	const [a, b] = await Promise.all(
		['boss@example.com', 'bob@example.com'].map(email => prisma.user.create({ data: { email, password: 'x' } })),
	)
	boss = a
	bob = b
	agent = await mcpContext(prisma, boss, 'boss-laptop')
})

afterAll(async () => {
	await prisma.$disconnect()
	await dispose()
})

/** A request's context, with a live binding that records each ping. */
function requestContext(d1: unknown = db): AppLoadContext {
	const base = testContext(d1)
	const live = {
		idFromName: (name: string) => name,
		get: (id: string) => ({
			changed: () => Promise.resolve(pinged.push(id)),
			revokeUser: () => Promise.resolve(0),
		}),
	}
	// The members action only calls these methods on the binding
	const env = { ...base.cloudflare.env, BOARD_LIVE: live as unknown as Env['BOARD_LIVE'] }
	return { ...base, cloudflare: { ...base.cloudflare, env } }
}

async function newProject(bobsRole: MemberRole | null = 'member'): Promise<string> {
	const project = await prisma.project.create({
		data: { name: 'Team', userId: boss.id, members: { create: { userId: boss.id, role: 'owner' } } },
	})
	if (bobsRole) await prisma.projectMember.create({ data: { projectId: project.id, userId: bob.id, role: bobsRole } })
	return project.id
}

let number = 0
async function newStory(projectId: string, state: string, owners: User[] = [bob], blockedReason?: string): Promise<string> {
	number++
	const story = await prisma.story.create({
		data: {
			projectId,
			number,
			position: number,
			title: `Story ${number}`,
			type: 'chore',
			state,
			iteration: 1,
			blockedReason,
			owners: { create: owners.map(o => ({ userId: o.id })) },
		},
	})
	return story.id
}

async function members(who: User, projectId: string, body: Record<string, unknown>, context = requestContext()) {
	const request = new Request(`http://localhost/tracker/${projectId}/members`, {
		method: 'POST',
		headers: { Cookie: await sessionCookie(context, who) },
		body: jsonToFormData(body),
	})
	const result = await membersAction({ request, params: { projectId }, context })
	return { context, status: result instanceof Response ? result.status : (result.init?.status ?? 200) }
}

const owners = async (storyId: string) =>
	(await prisma.storyOwner.findMany({ where: { storyId }, select: { user: { select: { email: true } } } }))
		.map(o => o.user.email)
		.sort()
const ownerHistory = (where: { storyId: string } | { projectId: string }) =>
	prisma.storyEvent.findMany({
		where: { ...where, field: 'owner' },
		select: { oldValue: true, newValue: true, actorUserId: true, actorKeyId: true, actorLabel: true },
	})
const bobOff = (by: User) => ({
	oldValue: bob.email,
	newValue: null,
	actorUserId: by.id,
	actorKeyId: null,
	actorLabel: by.email,
})

const Next = z.object({
	story: z.object({ id: z.string(), owners: z.array(z.string()) }).nullable(),
	counts: z.object({ blocked: z.number(), ownedByOthers: z.number() }).optional(),
})
const next = async (projectId: string, args: Record<string, unknown> = {}) =>
	Next.parse(okOf(await runTool(nextStory, { projectId, ...args }, agent)))

describe('someone stops working on a project', () => {
	const OPEN = ['unscheduled', 'unstarted', 'started', 'finished', 'delivered', 'rejected']
	const departures: Array<[string, () => User, () => Record<string, unknown>]> = [
		['removed', () => boss, () => ({ type: 'remove', userId: bob.id })],
		['leaves', () => bob, () => ({ type: 'leave' })],
		['becomes a viewer', () => boss, () => ({ type: 'changeRole', userId: bob.id, role: 'viewer' })],
	]

	for (const [name, who, body] of departures) {
		it(`${name}: off every unaccepted story, recorded once each, with one live ping`, async () => {
			const projectId = await newProject()
			const elsewhere = await newStory(await newProject(), 'unstarted')
			const open: string[] = []
			for (const state of OPEN) open.push(await newStory(projectId, state))
			const pair = await newStory(projectId, 'started', [bob, boss])
			const accepted = await newStory(projectId, 'accepted')

			const { context, status } = await members(who(), projectId, body())
			expect(status).toBeLessThan(400)

			for (const storyId of open) {
				expect(await owners(storyId)).toEqual([])
				expect(await ownerHistory({ storyId })).toEqual([bobOff(who())])
			}
			expect(await owners(pair)).toEqual([boss.email])
			expect(await ownerHistory({ storyId: pair })).toEqual([bobOff(who())])
			expect(await owners(accepted)).toEqual([bob.email])
			expect(await ownerHistory({ storyId: accepted })).toEqual([])
			expect(await owners(elsewhere)).toEqual([bob.email])

			pinged.length = 0
			const { env, ctx } = context.cloudflare
			flushProjectChanges(env, ctx, context.liveChanges)
			await vi.waitFor(() => expect(pinged).toEqual([projectId]))
		})
	}

	it('keeps their stories when they can still do the work, or could not be removed', async () => {
		const projectId = await newProject('owner')
		const storyId = await newStory(projectId, 'unstarted')
		await members(boss, projectId, { type: 'changeRole', userId: bob.id, role: 'member' })
		expect(await owners(storyId)).toEqual([bob.email])

		const alone = await newStory(projectId, 'unstarted', [boss])
		expect((await members(boss, projectId, { type: 'leave' })).status).toBe(409)
		expect(await owners(alone)).toEqual([boss.email])
		expect(await ownerHistory({ projectId })).toEqual([])
	})

	it('leaves my work, the projects page and next_story agreeing', async () => {
		const projectId = await newProject()
		const bobsAgent = await mcpContext(prisma, bob, `bob ${crypto.randomUUID()}`)
		const storyId = await newStory(projectId, 'unstarted')
		const mine = async () => {
			const context = requestContext()
			const request = new Request('http://localhost/tracker?list', { headers: { Cookie: await sessionCookie(context, bob) } })
			const page = await projectsLoader({ request, params: {}, context })
			if (page instanceof Response) throw new Error('expected the list')
			const work = z
				.object({ stories: z.array(z.object({ id: z.string() })) })
				.parse(okOf(await runTool(myWork, { limit: 100 }, bobsAgent)))
			return {
				page: page.data.myWork.some(w => w.project.id === projectId),
				tool: work.stories.some(s => s.id === storyId),
			}
		}
		expect(await mine()).toEqual({ page: true, tool: true })
		expect((await next(projectId)).counts).toMatchObject({ ownedByOthers: 1 })

		await members(boss, projectId, { type: 'changeRole', userId: bob.id, role: 'viewer' })
		expect(await mine()).toEqual({ page: false, tool: false })
		// Back as a member, the stories don't come back with them
		await members(boss, projectId, { type: 'changeRole', userId: bob.id, role: 'member' })
		expect(await mine()).toEqual({ page: false, tool: false })
		expect((await next(projectId)).story).toEqual({ id: storyId, owners: [boss.email] })
	})

	it('takes thousands of stories in one request, within D1’s limit, webhooks included', async () => {
		const COUNT = 5000
		const projectId = await newProject()
		await prisma.webhook.create({ data: { projectId, slot: 1, url: 'https://receiver.example/hook', secret: 'whsec_test' } })
		const ids = Array.from({ length: COUNT }, () => crypto.randomUUID())
		for (let i = 0; i < COUNT; i += 500) {
			const part = ids.slice(i, i + 500)
			await prisma.story.createMany({
				data: part.map((id, k) => ({ id, projectId, number: i + k + 1, title: 'Many', type: 'chore', state: 'unstarted' })),
			})
			await prisma.storyOwner.createMany({ data: part.map(storyId => ({ storyId, userId: bob.id })) })
		}

		let queries = 0
		const counted = new Proxy(db, {
			get(target, key) {
				const value: unknown = Reflect.get(target, key)
				if (typeof value !== 'function') return value
				return (...args: unknown[]): unknown => {
					if (key === 'prepare') queries++
					return value.apply(target, args)
				}
			},
		})
		const { context, status } = await members(boss, projectId, { type: 'remove', userId: bob.id }, requestContext(counted))
		expect(status).toBe(200)
		expect(queries).toBeLessThan(600)
		expect(await prisma.storyOwner.count({ where: { story: { projectId } } })).toBe(0)
		const recorded = await ownerHistory({ projectId })
		expect(recorded).toHaveLength(COUNT)
		expect(await prisma.story.count({ where: { projectId, events: { some: { field: 'owner', oldValue: bob.email } } } })).toBe(
			COUNT,
		)

		const reads = vi.spyOn(prisma.story, 'findMany')
		const sent: string[] = []
		await sendQueued(prisma, context.webhookEvents, {
			origin: 'https://tracker.example',
			rules: { dev: false, ownHosts: [] },
			transport: {
				fetch: async (_url, init) => {
					sent.push(String(init.body))
					return new Response(null, { status: 200 })
				},
				sleep: async () => {},
				now: () => Date.now(),
			},
		})
		expect(reads.mock.calls.length).toBeLessThan(5)
		reads.mockRestore()
		expect(sent).toHaveLength(MAX_EVENTS + 1)
		expect(JSON.parse(sent[0])).toMatchObject({
			event: 'story.updated',
			actor: { type: 'person', name: 'boss' },
			story: { owners: [] },
			changes: [{ field: 'owner', from: bob.email, to: null }],
		})
		const Batch = z.object({ event: z.literal('batch'), batch: z.object({ events: z.number(), stories: z.array(z.number()) }) })
		const { batch } = Batch.parse(JSON.parse(sent[MAX_EVENTS]))
		expect(batch.events).toBe(COUNT - MAX_EVENTS)
		expect(batch.stories).toHaveLength(50)
	}, 120_000)
})

describe('owners changed at the same moment', () => {
	it('records each story once when others take them off too', async () => {
		const projectId = await newProject()
		const ids: string[] = []
		for (let i = 0; i < 12; i++) ids.push(await newStory(projectId, 'unstarted'))
		const context = requestContext()
		const cookie = await sessionCookie(context, boss)
		const act = (body: Record<string, unknown>) =>
			boardAction({
				request: new Request(`http://localhost/tracker/${projectId}`, {
					method: 'POST',
					headers: { Cookie: cookie },
					body: jsonToFormData(body),
				}),
				params: { projectId },
				context,
			})
		await Promise.all([
			...ids.slice(0, 4).map(storyId => act({ type: 'removeOwner', storyId, userId: bob.id })),
			members(boss, projectId, { type: 'remove', userId: bob.id }),
			...ids.slice(4, 8).map(storyId => runTool(updateStory, { projectId, storyId, owners: [boss.email] }, agent)),
		])
		for (const [i, storyId] of ids.entries()) {
			expect(await owners(storyId)).toEqual(i >= 4 && i < 8 ? [boss.email] : [])
			expect((await ownerHistory({ storyId })).filter(e => e.oldValue === bob.email)).toHaveLength(1)
		}
	})

	// A client whose departure finishes just before its first owner write lands, after it checked who may own stories
	function removedMeanwhile(projectId: string): PrismaClient {
		let removed = false
		const storyOwner = new Proxy(prisma.storyOwner, {
			get(target, key) {
				const method: unknown = Reflect.get(target, key)
				if ((key !== 'create' && key !== 'upsert') || typeof method !== 'function') return method
				return async (args: unknown): Promise<unknown> => {
					if (!removed) {
						removed = true
						await removeMember(prisma, projectId, bob.id, userActor(boss))
					}
					return method.call(target, args)
				}
			},
		})
		return new Proxy(prisma, { get: (target, key) => (key === 'storyOwner' ? storyOwner : Reflect.get(target, key)) })
	}

	it('never leaves someone on a story added to them as they were removed', async () => {
		const one = await newProject()
		const added = await newStory(one, 'unstarted', [])
		const refused = await addOwner(removedMeanwhile(one), one, added, bob.id)
		expect(refused).toMatchObject({ ok: false, error: expect.stringContaining(`must be one of: ${boss.email}.`) })
		expect(await owners(added)).toEqual([])

		const two = await newProject()
		const replaced = await newStory(two, 'unstarted', [])
		const wanted = [bob, boss].map(u => ({ userId: u.id, email: u.email }))
		expect(await replaceOwners(removedMeanwhile(two), two, replaced, wanted)).toEqual([
			{ field: 'owner', oldValue: null, newValue: boss.email },
		])
		expect(await owners(replaced)).toEqual([boss.email])
	})

	it('still records the other stories when one is deleted meanwhile', async () => {
		const projectId = await newProject()
		const ids = [await newStory(projectId, 'unstarted'), await newStory(projectId, 'unstarted')]
		await recordRemovals(prisma, userActor(boss), projectId, [ids[0], 'deleted', ids[1]], { field: 'owner', oldValue: bob.email })
		for (const storyId of ids) expect(await ownerHistory({ storyId })).toEqual([bobOff(boss)])
	})

	it('touches nothing when they are back on the project by then', async () => {
		const projectId = await newProject()
		const storyId = await newStory(projectId, 'unstarted')
		await dropFormerOwner(prisma, projectId, bob.id, userActor(boss))
		expect(await owners(storyId)).toEqual([bob.email])
		expect(await ownerHistory({ storyId })).toEqual([])
	})
})

describe('next_story with owners from before', () => {
	for (const role of [null, 'viewer'] as const) {
		it(`hands out a story whose owner is ${role ?? 'not on the project'}, and whoever starts it takes their place`, async () => {
			const projectId = await newProject(role)
			const stale = await newStory(projectId, 'unstarted')
			expect((await next(projectId, { start: false })).story).toEqual({ id: stale, owners: [bob.email] })
			expect((await next(projectId)).story).toEqual({ id: stale, owners: [boss.email] })
			const history = await ownerHistory({ storyId: stale })
			expect(history.map(e => [e.oldValue, e.newValue])).toEqual([
				[bob.email, null],
				[null, boss.email],
			])
		})
	}

	it('counts them as nobody’s, and a pair with a current teammate as theirs', async () => {
		const projectId = await newProject(null)
		const mate = await prisma.user.create({ data: { email: `mate-${crypto.randomUUID()}@example.com`, password: 'x' } })
		await prisma.projectMember.create({ data: { projectId, userId: mate.id, role: 'member' } })
		await newStory(projectId, 'unstarted', [bob], 'Waiting on legal')
		await newStory(projectId, 'rejected', [bob, mate])
		expect(await next(projectId)).toMatchObject({ story: null, counts: { blocked: 1, ownedByOthers: 1 } })
	})
})
