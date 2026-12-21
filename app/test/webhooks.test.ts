import { createHash, createHmac } from 'node:crypto'
import type { PrismaClient } from '@prisma/client'
import type { AppLoadContext } from 'react-router'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { addComment } from '~/mcp/tools/addComment'
import { createEpic } from '~/mcp/tools/createEpic'
import { moveStory } from '~/mcp/tools/moveStory'
import { nextStory } from '~/mcp/tools/nextStory'
import { updateStory } from '~/mcp/tools/updateStory'
import type { McpContext } from '~/mcp/types'
import { action as createStoryApi } from '~/routes/api.projects.$projectId.stories'
import { action as boardAction } from '~/routes/tracker.$projectId'
import { action as settingsAction, loader as settingsLoader } from '~/routes/tracker.$projectId_.settings'
import { jsonToFormData } from '~/utils/deserialise'
import { importStories, startImport } from '~/utils/pivotal-import/import.server'
import { flushWebhooks, MAX_FAILURES, sendQueued, signature, type Transport } from '~/webhooks/deliver.server'
import { MAX_EVENTS, queueWebhooksThrough, type QueuedEvent } from '~/webhooks/queue.server'
import { deliveriesPaused, hourOf, MAX_POSTS_PER_HOUR } from '~/webhooks/usage.server'
import { MAX_LOGGED } from '~/webhooks/log.server'
import { listWebhooks, MAX_PER_HOST, MAX_WEBHOOKS } from '~/webhooks/webhooks.server'
import { sessionCookie, testContext } from './context'
import { createTestDb } from './d1'
import { mcpContext, okOf, runTool } from './mcp'

// The AWS SDK doesn't load under vitest; email is unconfigured here anyway
vi.mock('@aws-sdk/client-ses', () => ({ SESClient: class {}, SendEmailCommand: class {} }))

const ROLES = ['owner', 'member', 'viewer'] as const
type Who = (typeof ROLES)[number] | 'stranger'
const HOOK_URL = 'https://receiver.example/hook'
const SECRET = 'whsec_test'

let prisma: PrismaClient
let dispose: () => Promise<void>
let context: AppLoadContext
const users = {} as Record<Who, { id: string; email: string; cookie: string }>
let projectId = ''
let hookId = ''

beforeAll(async () => {
	const test = await createTestDb()
	prisma = test.prisma
	dispose = test.dispose
	context = testContext(test.db)
	for (const who of [...ROLES, 'stranger'] as const) {
		const user = await prisma.user.create({ data: { email: `${who}@example.com`, password: 'x' } })
		users[who] = { id: user.id, email: user.email, cookie: await sessionCookie(context, user) }
	}
})

afterAll(async () => {
	await prisma.$disconnect()
	await dispose()
})

async function newProject(name: string): Promise<string> {
	const project = await prisma.project.create({ data: { name, userId: users.owner.id } })
	await prisma.projectMember.createMany({ data: ROLES.map(role => ({ projectId: project.id, userId: users[role].id, role })) })
	return project.id
}

beforeEach(async () => {
	projectId = await newProject('Acme')
	hookId = (await prisma.webhook.create({ data: { projectId, slot: 1, url: HOOK_URL, secret: SECRET } })).id
	context.webhookEvents.length = 0
})

const Payload = z.looseObject({
	event: z.string(),
	actor: z.object({ type: z.string(), name: z.string() }),
	story: z.looseObject({ title: z.string(), state: z.string() }).optional(),
	changes: z.array(z.object({ field: z.string(), from: z.unknown(), to: z.unknown() })).optional(),
})

interface Sent {
	url: string
	headers: Headers
	body: string
	payload: z.infer<typeof Payload>
}

const NOON = Date.parse('2026-12-18T12:00:00.000Z')

/** A receiver answering with each reply in turn, then the last one again, on a clock that only sleeping or a timeout moves. */
function receiver(...replies: Array<number | 'down' | 'hangs'>) {
	const sent: Sent[] = []
	const slept: number[] = []
	let clock = NOON
	const transport: Transport = {
		fetch: async (url, init) => {
			const body = String(init.body)
			sent.push({ url, headers: new Headers(init.headers), body, payload: Payload.parse(JSON.parse(body)) })
			const reply = replies[Math.min(sent.length, replies.length) - 1] ?? 200
			if (reply === 'down') throw new TypeError('fetch failed')
			if (reply === 'hangs') {
				clock += 10_000
				throw new DOMException('The operation timed out', 'TimeoutError')
			}
			return new Response(null, { status: reply })
		},
		sleep: async ms => {
			slept.push(ms)
			clock += ms
		},
		now: () => clock,
	}
	return { sent, slept, transport }
}

/** A healthy receiver that takes `ms` to answer 200, and times out when given less. */
function slowReceiver(ms: number) {
	const sent: string[] = []
	let clock = NOON
	let allowed = 0
	const timeout = vi.spyOn(AbortSignal, 'timeout').mockImplementation(limit => {
		allowed = limit
		return new AbortController().signal
	})
	const transport: Transport = {
		fetch: async (_url, init) => {
			sent.push(String(init.body))
			clock += Math.min(ms, allowed)
			if (ms > allowed) throw new DOMException('The operation timed out', 'TimeoutError')
			return new Response(null, { status: 200 })
		},
		sleep: async wait => void (clock += wait),
		now: () => clock,
	}
	return { sent, transport, restore: () => timeout.mockRestore() }
}

const prodRules = { dev: false, ownHosts: ['tracker.example'] }

async function deliver(transport: Transport, events: QueuedEvent[] = context.webhookEvents.splice(0)) {
	await sendQueued(prisma, events, { origin: 'https://tracker.example', rules: prodRules, transport })
}

/** What this project's webhook gets for the changes queued so far. */
async function received(): Promise<Array<z.infer<typeof Payload>>> {
	const { sent, transport } = receiver()
	await deliver(transport)
	return sent.map(s => s.payload)
}

const hook = () => prisma.webhook.findUniqueOrThrow({ where: { id: hookId } })

async function settle<T>(run: () => Promise<T>): Promise<T | Response> {
	try {
		return await run()
	} catch (thrown) {
		if (thrown instanceof Response) return thrown
		throw thrown
	}
}
const status = (result: unknown) =>
	result instanceof Response ? result.status : ((result as { init?: { status?: number } | null }).init?.status ?? 200)

function request(path: string, who: Who, body?: Record<string, unknown>): Request {
	const headers = new Headers({ Cookie: users[who].cookie })
	const url = `http://localhost/tracker/${projectId}${path}`
	return body ? new Request(url, { method: 'POST', headers, body: jsonToFormData(body) }) : new Request(url, { headers })
}
const board = (body: Record<string, unknown>) =>
	boardAction({ request: request('', 'member', body), params: { projectId }, context })
const settings = (who: Who, body: Record<string, unknown>) =>
	settle(() => settingsAction({ request: request('/settings', who, body), params: { projectId }, context }))

let number = 0
const addStory = (data: { title?: string; state?: string } = {}) =>
	prisma.story.create({
		data: { projectId, number: ++number, title: 'Charge tax', type: 'feature', state: 'unstarted', iteration: 1, ...data },
	})

/** An MCP context whose writes queue on the shared context, as a real request's do. */
async function agent(): Promise<McpContext> {
	const ctx = await mcpContext(prisma, users.member, `agent ${crypto.randomUUID()}`)
	queueWebhooksThrough(ctx.prisma, context.webhookEvents)
	return ctx
}

describe('every write path queues its events once', () => {
	it('covers the board: create, edit, start, reject with a reason, comment and delete', async () => {
		await board({ type: 'create', id: 'new-story', title: 'Invoices', storyType: 'feature', points: '2' })
		expect(await received()).toMatchObject([
			{ event: 'story.created', actor: { type: 'person', name: 'member' }, story: { title: 'Invoices', points: 2 } },
		])

		await board({ type: 'update', storyId: 'new-story', title: 'Invoices, paid', points: '4', state: 'started' })
		const [edit, ...more] = await received()
		expect(more).toEqual([])
		expect(edit).toMatchObject({ event: 'story.state_changed', story: { state: 'started', owners: ['member@example.com'] } })
		expect(edit?.changes?.map(c => c.field).sort()).toEqual(['owner', 'points', 'state', 'title'])

		await prisma.story.update({ where: { id: 'new-story' }, data: { state: 'delivered' } })
		await board({ type: 'transition', storyId: 'new-story', action: 'reject', reason: 'No totals' })
		expect((await received()).map(p => p.event)).toEqual(['story.state_changed', 'comment.added'])

		await board({ type: 'addComment', storyId: 'new-story', content: 'Again please' })
		expect(await received()).toMatchObject([{ event: 'comment.added', comment: { content: 'Again please' } }])

		await board({ type: 'delete', storyId: 'new-story' })
		expect(await received()).toMatchObject([{ event: 'story.deleted', story: { title: 'Invoices, paid', state: 'rejected' } }])
	})

	it('covers epics on the board, and sends nothing when an edit changes nothing', async () => {
		await board({ type: 'createEpic', name: 'billing' })
		await board({ type: 'createEpic', name: 'search' })
		expect((await received()).map(p => p.event)).toEqual(['epic.changed', 'epic.changed'])
		const search = await prisma.epic.findFirstOrThrow({ where: { projectId, label: { name: 'search' } } })
		await board({ type: 'updateEpic', epicId: search.id, rank: 1 })
		await board({ type: 'updateEpic', epicId: search.id, name: 'search' })
		await board({ type: 'deleteEpic', epicId: search.id })
		expect((await received()).map(p => p.changes)).toEqual([
			[{ field: 'position', from: 2, to: 1 }],
			[{ field: 'deleted', from: 'search', to: null }],
		])
	})

	it('covers MCP, naming the key', async () => {
		const ctx = await agent()
		const story = await addStory()
		okOf(await runTool(nextStory, { projectId }, ctx))
		expect(await received()).toMatchObject([
			{ event: 'story.state_changed', actor: { type: 'agent', name: ctx.user.apiKey.name }, story: { state: 'started' } },
		])
		okOf(await runTool(updateStory, { projectId, storyId: story.id, title: 'Charge VAT', state: 'finished' }, ctx))
		okOf(await runTool(addComment, { projectId, storyId: story.id, content: 'Done' }, ctx))
		okOf(await runTool(createEpic, { projectId, name: 'tax' }, ctx))
		expect((await received()).map(p => p.event)).toEqual(['story.state_changed', 'comment.added', 'epic.changed'])
	})

	it('covers REST', async () => {
		const key = `lt_${crypto.randomUUID()}`
		const name = `rest ${crypto.randomUUID()}`
		const keyHash = createHash('sha256').update(key).digest('hex')
		await prisma.apiKey.create({ data: { userId: users.member.id, name, keyHash, prefix: 'lt_' } })
		const response = await createStoryApi({
			request: new Request(`http://localhost/api/projects/${projectId}/stories`, {
				method: 'POST',
				headers: { Authorization: `Bearer ${key}` },
				body: JSON.stringify({ title: 'From the API' }),
			}),
			params: { projectId },
			context,
		})
		expect(status(response)).toBe(201)
		expect(await received()).toMatchObject([
			{ event: 'story.created', actor: { type: 'agent', name }, story: { title: 'From the API' } },
		])
	})

	it('tells the old project a moved story is gone and the new one it was created, neither naming the other', async () => {
		await prisma.project.update({ where: { id: projectId }, data: { name: 'Hush hush' } })
		const other = await newProject('Secret plans')
		await prisma.webhook.create({ data: { projectId: other, slot: 1, url: 'https://other.example/hook', secret: 's' } })
		const story = await addStory()
		okOf(await runTool(moveStory, { projectId, storyId: story.id, toProjectId: other }, await agent()))
		const { sent, transport } = receiver()
		await deliver(transport)
		const here = sent.filter(s => s.url === HOOK_URL)
		expect(here.map(s => s.payload.event)).toEqual(['story.deleted'])
		expect(here[0]?.body).not.toContain('Secret plans')
		const there = sent.filter(s => s.url !== HOOK_URL)
		expect(there.map(s => s.payload.event)).toEqual(['story.created'])
		expect(there[0]?.body).not.toContain('Hush hush')
		expect(there[0]?.body).not.toContain(projectId)
		expect(there[0]?.payload).not.toHaveProperty('changes')
	})

	it('sends an import as one event, not one per story', async () => {
		queueWebhooksThrough(prisma, context.webhookEvents)
		const { projectId: imported, importToken } = await startImport(
			prisma,
			users.owner.id,
			{ type: 'start', name: 'Old', projectStart: null, iterationLength: null, velocity: null, labels: [], nextStoryNumber: 4 },
			'secret',
		)
		await prisma.webhook.create({ data: { projectId: imported, slot: 1, url: HOOK_URL, secret: SECRET } })
		const row = {
			pivotalId: null,
			description: '',
			type: 'feature',
			state: 'unscheduled',
			points: null,
			priority: false,
			position: 1,
			deadline: null,
			createdAt: null,
			acceptedAt: null,
			blockedReason: null,
			proofUrl: null,
			labels: [],
			comments: [],
			requestedBy: null,
			ownedBy: [],
		} as const
		const stories = ['A', 'B', 'C'].map((title, i) => ({ ...row, number: i + 1, title, labels: [], comments: [], ownedBy: [] }))
		await importStories(prisma, users.owner.id, imported, stories, { secret: 'secret', token: importToken })
		expect(await received()).toMatchObject([
			{ event: 'import', actor: { type: 'import', name: 'Pivotal import' }, import: { stories: 3 } },
		])
	})
})

describe('delivery', () => {
	const comment = async () => {
		const story = await addStory()
		await board({ type: 'addComment', storyId: story.id, content: 'Hi' })
	}

	it('signs the exact body with the webhook secret', async () => {
		await comment()
		const { sent, transport } = receiver(204)
		await deliver(transport)
		const [only] = sent
		expect(sent).toHaveLength(1)
		expect(only?.url).toBe(HOOK_URL)
		expect(only?.headers.get('content-type')).toBe('application/json')
		const expected = createHmac('sha256', SECRET)
			.update(only?.body ?? '')
			.digest('hex')
		expect(only?.headers.get('x-opentracker-signature')).toBe(`sha256=${expected}`)
		expect(await signature('other', only?.body ?? '')).not.toBe(`sha256=${expected}`)
		expect(await hook()).toMatchObject({ lastStatus: 204, lastError: null, failures: 0, disabledAt: null })
	})

	it('retries after 1 s and 5 s, then stops at the first success', async () => {
		await comment()
		const { sent, slept, transport } = receiver(500, 'down', 200)
		await deliver(transport)
		expect(slept).toEqual([1000, 5000])
		expect(new Set(sent.map(s => s.body)).size).toBe(1)
		expect(sent).toHaveLength(3)
		expect(await hook()).toMatchObject({ lastStatus: 200, failures: 0 })
	})

	it('gives up after three attempts and records the last one as one failure', async () => {
		await comment()
		const { sent, transport } = receiver(500, 500, 503)
		await deliver(transport)
		expect(sent).toHaveLength(3)
		expect(await hook()).toMatchObject({ lastStatus: 503, lastError: null, failures: 1 })
	})

	it('stops early when a receiver hangs, so the result is saved before the request runs out', async () => {
		await comment()
		const { sent, transport } = receiver('hangs')
		await deliver(transport)
		expect(sent).toHaveLength(2)
		expect(await hook()).toMatchObject({ lastStatus: null, lastError: 'Timed out', failures: 1 })
	})

	const comments = (count: number, storyId: string): QueuedEvent[] =>
		Array.from({ length: count }, (_, i) => ({
			projectId,
			actor: { userId: users.owner.id, keyId: null, label: users.owner.email },
			at: new Date(NOON),
			kind: 'comment',
			storyId,
			comment: { id: `c${i}`, content: `Note ${i}` },
		}))

	it('stops at the deadline without failing a slow healthy receiver for what was never sent', async () => {
		await prisma.webhook.update({ where: { id: hookId }, data: { failures: MAX_FAILURES - 1 } })
		const story = await addStory()
		const { sent, transport, restore } = slowReceiver(4_000)
		try {
			await deliver(transport, comments(30, story.id))
		} finally {
			restore()
		}
		// Six take 24 s; the seventh would be cut off by our deadline, not by the receiver
		expect(sent.length).toBeLessThanOrEqual(7)
		expect(await hook()).toMatchObject({ lastStatus: 200, lastError: '24 not sent', failures: 0, disabledAt: null })
	})

	it('sends 50 of a 100-event request and one batch event for the rest, and saves one result', async () => {
		const stories: Array<{ id: string; number: number }> = []
		for (let i = 0; i < 100; i++) stories.push(await addStory({ title: `S${i}` }))
		const write = vi.spyOn(prisma.webhook, 'updateMany')
		const { sent, transport } = receiver(200)
		await deliver(
			transport,
			stories.flatMap(story => comments(1, story.id)),
		)
		expect(write).toHaveBeenCalledTimes(1)
		write.mockRestore()
		expect(sent).toHaveLength(MAX_EVENTS + 1)
		expect(sent.slice(0, -1).every(s => s.payload.event === 'comment.added')).toBe(true)
		expect(sent.at(-1)?.payload).toMatchObject({
			event: 'batch',
			actor: { type: 'person', name: 'owner' },
			batch: { events: 50, stories: stories.slice(50).map(s => s.number) },
		})
		expect(await hook()).toMatchObject({ lastStatus: 200, lastError: null, failures: 0 })
	})

	it('counts one failure for a request, however many of its events failed', async () => {
		const story = await addStory()
		await deliver(receiver(500).transport, comments(10, story.id))
		expect(await hook()).toMatchObject({ lastStatus: 500, failures: 1, disabledAt: null })
	})

	it('keeps at most six requests open, so a waiting one is not timed out', async () => {
		await prisma.webhook.createMany({
			data: Array.from({ length: 9 }, (_, i) => ({ projectId, slot: i + 2, url: `https://r${i}.example/`, secret: 's' })),
		})
		const story = await addStory()
		const base = receiver(200).transport
		let open = 0
		let most = 0
		const transport: Transport = {
			...base,
			fetch: async (url, init) => {
				most = Math.max(most, ++open)
				await new Promise(resolve => setTimeout(resolve, 5))
				open--
				return base.fetch(url, init)
			},
		}
		await deliver(transport, comments(1, story.id))
		expect(most).toBe(6)
		expect(await prisma.webhook.count({ where: { projectId, lastStatus: 200 } })).toBe(10)
	})

	it('pauses a project past its hourly POSTs, counting retries, without failing its webhooks', async () => {
		const story = await addStory()
		const hour = new Date(NOON)
		await prisma.webhookUsage.create({ data: { projectId, hour, posts: MAX_POSTS_PER_HOUR - 5 } })
		// One event that takes three tries
		await deliver(receiver(500, 500, 200).transport, comments(1, story.id))
		expect((await prisma.webhookUsage.findUniqueOrThrow({ where: { projectId } })).posts).toBe(MAX_POSTS_PER_HOUR - 2)
		expect(await deliveriesPaused(prisma, projectId, hour)).toBe(false)

		const partly = receiver(200)
		await deliver(partly.transport, comments(5, story.id))
		expect(partly.sent).toHaveLength(2)
		expect(await hook()).toMatchObject({ lastStatus: 200, lastError: '3 not sent', failures: 0 })
		expect(await deliveriesPaused(prisma, projectId, hour)).toBe(true)

		const over = receiver(500)
		await deliver(over.transport, comments(5, story.id))
		expect(over.sent).toEqual([])
		expect(await hook()).toMatchObject({ lastStatus: 200, failures: 0 })

		const nextHour = new Date(NOON + 60 * 60 * 1000)
		expect(await deliveriesPaused(prisma, projectId, nextHour)).toBe(false)
		const later = receiver(200)
		await deliver({ ...later.transport, now: () => nextHour.getTime() }, comments(1, story.id))
		expect(later.sent).toHaveLength(1)
		expect(await prisma.webhookUsage.findUnique({ where: { projectId } })).toMatchObject({ hour: nextHour, posts: 1 })
	})

	it('never goes past the hourly POSTs when requests run at once', async () => {
		const story = await addStory()
		await prisma.webhookUsage.create({ data: { projectId, hour: new Date(NOON), posts: MAX_POSTS_PER_HOUR - 10 } })
		const receivers = Array.from({ length: 5 }, () => receiver(200))
		await Promise.all(receivers.map(r => deliver(r.transport, comments(4, story.id))))
		expect(receivers.reduce((total, r) => total + r.sent.length, 0)).toBeLessThanOrEqual(10)
	})

	it('holds the hourly POSTs when many failing requests retry at once, and logs no database error once paused', async () => {
		const logged = vi.spyOn(console, 'error')
		const story = await addStory()
		await prisma.webhookUsage.create({ data: { projectId, hour: new Date(NOON), posts: MAX_POSTS_PER_HOUR - 10 } })
		const receivers = Array.from({ length: 20 }, () => receiver(500))
		await Promise.all(receivers.map(r => deliver(r.transport, comments(1, story.id))))
		expect(receivers.reduce((total, r) => total + r.sent.length, 0)).toBe(10)
		expect((await prisma.webhookUsage.findUniqueOrThrow({ where: { projectId } })).posts).toBe(MAX_POSTS_PER_HOUR)

		// With room for every try, all 60 are made and counted
		await prisma.webhookUsage.update({ where: { projectId }, data: { posts: 0 } })
		await prisma.webhook.update({ where: { id: hookId }, data: { failures: 0, disabledAt: null } })
		const roomy = Array.from({ length: 20 }, () => receiver(500))
		await Promise.all(roomy.map(r => deliver(r.transport, comments(1, story.id))))
		expect(roomy.reduce((total, r) => total + r.sent.length, 0)).toBe(60)
		expect((await prisma.webhookUsage.findUniqueOrThrow({ where: { projectId } })).posts).toBe(60)

		expect(logged).not.toHaveBeenCalled()
		logged.mockRestore()
	})

	it('logs how each delivery went, newest first, with no body or secret', async () => {
		const story = await addStory()
		await deliver(receiver('down', 'down', 'down', 200).transport, [
			...comments(1, story.id),
			{ ...comments(1, story.id)[0], kind: 'import', stories: 3 },
		])
		const [logged] = await listWebhooks(prisma, projectId)
		expect(logged?.deliveries).toMatchObject([
			{ event: 'import', status: 200, error: null },
			{ event: 'comment.added', status: null, error: 'No connection' },
		])
		const rows = JSON.stringify(await prisma.webhookDelivery.findMany({ where: { webhookId: hookId } }))
		expect(rows).not.toContain('Note 0')
		expect(rows).not.toContain(SECRET)
	})

	it('keeps the newest 20 deliveries of each webhook, and none of one that is deleted', async () => {
		const other = await prisma.webhook.create({ data: { projectId, slot: 2, url: 'https://other.example/', secret: 's' } })
		const story = await addStory()
		await deliver(receiver(500, 500, 500, 200).transport, comments(1, story.id))
		const later = (minutes: number) => ({ ...receiver(204).transport, now: () => NOON + minutes * 60_000 })
		await deliver(later(1), comments(45, story.id))
		await deliver(later(2), comments(3, story.id))
		for (const webhookId of [hookId, other.id]) {
			const rows = await prisma.webhookDelivery.findMany({ where: { webhookId }, orderBy: { sentAt: 'desc' } })
			expect(rows).toHaveLength(MAX_LOGGED)
			expect(rows.every(r => r.status === 204)).toBe(true)
			expect(rows.filter(r => r.sentAt.getTime() >= NOON + 120_000)).toHaveLength(3)
		}
		await settings('owner', { type: 'deleteWebhook', id: other.id })
		expect(await prisma.webhookDelivery.count({ where: { webhookId: other.id } })).toBe(0)
	})

	it('loses only the retry when reserving it fails, and still sends and saves every webhook', async () => {
		const other = await prisma.webhook.create({ data: { projectId, slot: 2, url: 'https://other.example/', secret: 's' } })
		const story = await addStory()
		const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
		const reserve = vi.spyOn(prisma.webhookUsage, 'updateManyAndReturn')
		const sent: string[] = []
		const transport: Transport = {
			...receiver().transport,
			fetch: async url => {
				sent.push(url)
				// The first tries are reserved by now
				reserve.mockRejectedValue(new Error('D1 is down'))
				return new Response(null, { status: url === HOOK_URL ? 500 : 200 })
			},
		}
		try {
			await deliver(transport, comments(2, story.id))
		} finally {
			reserve.mockRestore()
		}
		expect(sent.filter(url => url === HOOK_URL)).toHaveLength(2)
		expect(sent.filter(url => url === other.url)).toHaveLength(2)
		expect(await hook()).toMatchObject({ lastStatus: 500, failures: 1 })
		expect(await prisma.webhook.findUniqueOrThrow({ where: { id: other.id } })).toMatchObject({ lastStatus: 200, failures: 0 })
		expect(logged).toHaveBeenCalledWith(expect.stringContaining('Reserving a webhook retry failed'), expect.any(Error))
		logged.mockRestore()
	})

	it('starts the hour once when the first requests arrive together', async () => {
		const logged = vi.spyOn(console, 'error')
		const story = await addStory()
		await Promise.all(Array.from({ length: 10 }, () => deliver(receiver(200).transport, comments(1, story.id))))
		expect((await prisma.webhookUsage.findUniqueOrThrow({ where: { projectId } })).posts).toBe(10)
		expect(logged).not.toHaveBeenCalled()
		logged.mockRestore()
	})

	it('does not follow redirects', async () => {
		await comment()
		const { transport } = receiver(302)
		await deliver(transport)
		expect(await hook()).toMatchObject({ lastStatus: 302, lastError: 'Redirected', failures: 1 })
	})

	it('never calls a stored URL that fails the check', async () => {
		await prisma.webhook.update({ where: { id: hookId }, data: { url: 'https://169.254.169.254/' } })
		await comment()
		const { sent, transport } = receiver()
		await deliver(transport)
		expect(sent).toEqual([])
		expect(await hook()).toMatchObject({ lastStatus: null, failures: 1 })
	})

	it('turns a webhook off after 20 failures in a row, and sends it nothing until an owner enables it', async () => {
		await prisma.webhook.update({ where: { id: hookId }, data: { failures: MAX_FAILURES - 2 } })
		await comment()
		await deliver(receiver(500).transport)
		expect((await hook()).disabledAt).toBeNull()
		await comment()
		await deliver(receiver(500).transport)
		expect((await hook()).disabledAt).not.toBeNull()

		await comment()
		expect(await received()).toEqual([])

		expect(status(await settings('owner', { type: 'enableWebhook', id: hookId }))).toBe(200)
		expect(await hook()).toMatchObject({ disabledAt: null, failures: 0 })
		await comment()
		expect(await received()).toHaveLength(1)
	})

	it('starts the count again after a success', async () => {
		await prisma.webhook.update({ where: { id: hookId }, data: { failures: MAX_FAILURES - 1 } })
		await comment()
		await deliver(receiver(200).transport)
		expect((await hook()).failures).toBe(0)
	})

	it('only logs when sending breaks, and empties the queue', async () => {
		await comment()
		const waited: Promise<unknown>[] = []
		const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
		const broken = testContext(null)
		broken.webhookEvents = context.webhookEvents.splice(0)
		broken.cloudflare.ctx.waitUntil = promise => void waited.push(promise)
		flushWebhooks(new Request('https://tracker.example/'), broken)
		expect(broken.webhookEvents).toEqual([])
		await expect(Promise.all(waited)).resolves.toBeDefined()
		expect(logged).toHaveBeenCalled()
		logged.mockRestore()
	})
})

describe('managing webhooks', () => {
	const load = (who: Who) => settle(() => settingsLoader({ request: request('/settings', who), params: { projectId }, context }))

	it('is owners only: nobody else can list, add, delete or enable', async () => {
		await prisma.webhook.update({ where: { id: hookId }, data: { disabledAt: new Date() } })
		for (const who of ['member', 'viewer', 'stranger'] as const) {
			const refused = who === 'stranger' ? 404 : 403
			expect(status(await load(who)), who).toBe(refused)
			for (const body of [
				{ type: 'addWebhook', url: 'https://mine.example/hook' },
				{ type: 'deleteWebhook', id: hookId },
				{ type: 'enableWebhook', id: hookId },
			]) {
				expect(status(await settings(who, body)), `${who} ${body.type}`).toBe(refused)
			}
		}
		expect(await prisma.webhook.count({ where: { projectId } })).toBe(1)
		expect((await hook()).disabledAt).not.toBeNull()
	})

	it('shows the secret once, when the webhook is added', async () => {
		const result = await settings('owner', { type: 'addWebhook', url: 'https://mine.example/hook' })
		const added = z.object({ data: z.object({ type: z.literal('webhookAdded'), secret: z.string() }) }).parse(result).data
		expect(added.secret).toMatch(/^whsec_[0-9a-f]{64}$/)
		const page = await load('owner')
		if (page instanceof Response) throw new Error(`settings got ${page.status}`)
		expect(page.webhooks.map(w => w.url)).toEqual([HOOK_URL, 'https://mine.example/hook'])
		expect(JSON.stringify(page)).not.toContain(added.secret)
		expect(JSON.stringify(page)).not.toContain(SECRET)
	})

	it('refuses a bad URL, a repeat and an eleventh webhook', async () => {
		expect(status(await settings('owner', { type: 'addWebhook', url: 'https://10.0.0.1/hook' }))).toBe(400)
		expect(status(await settings('owner', { type: 'addWebhook', url: HOOK_URL }))).toBe(400)
		await prisma.webhook.createMany({
			data: Array.from({ length: MAX_WEBHOOKS - 1 }, (_, i) => ({
				projectId,
				slot: i + 2,
				url: `https://r${i}.example/`,
				secret: 's',
			})),
		})
		expect(status(await settings('owner', { type: 'addWebhook', url: 'https://eleven.example/' }))).toBe(400)
		expect(await prisma.webhook.count({ where: { projectId } })).toBe(MAX_WEBHOOKS)
	})

	it('holds the limits when many are added at once: ten per project, three per host', async () => {
		const add = (url: string) => settings('owner', { type: 'addWebhook', url })
		const sameHost = await Promise.all(Array.from({ length: 6 }, (_, i) => add(`https://RECEIVER.example:${9000 + i}/hook`)))
		expect(sameHost.filter(r => status(r) === 200)).toHaveLength(MAX_PER_HOST - 1)
		const anyHost = await Promise.all(Array.from({ length: 14 }, (_, i) => add(`https://r${i}.example/`)))
		expect(anyHost.filter(r => status(r) === 200)).toHaveLength(MAX_WEBHOOKS - MAX_PER_HOST)
		expect(await prisma.webhook.count({ where: { projectId } })).toBe(MAX_WEBHOOKS)
	})

	it('says on the settings page when deliveries are paused', async () => {
		await prisma.webhookUsage.create({ data: { projectId, hour: hourOf(Date.now()), posts: MAX_POSTS_PER_HOUR } })
		const page = await load('owner')
		if (page instanceof Response) throw new Error(`settings got ${page.status}`)
		expect(page.webhooksPaused).toBe(true)
	})

	it("deletes one of this project's webhooks, never another project's", async () => {
		const other = await prisma.webhook.create({
			data: { projectId: await newProject('Other'), slot: 1, url: HOOK_URL, secret: 's' },
		})
		await settings('owner', { type: 'deleteWebhook', id: other.id })
		await settings('owner', { type: 'deleteWebhook', id: hookId })
		expect(await prisma.webhook.count({ where: { id: other.id } })).toBe(1)
		expect(await prisma.webhook.count({ where: { projectId } })).toBe(0)
	})
})
