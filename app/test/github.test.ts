import { createHmac, randomUUID } from 'node:crypto'
import { PrismaD1 } from '@prisma/adapter-d1'
import { PrismaClient } from '@prisma/client'
import type { AppLoadContext } from 'react-router'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { applyPush, MAX_STORIES } from '~/github/apply.server'
import { ABANDONED_MS, oncePerRef } from '~/github/claims.server'
import { MAX_LISTED } from '~/github/comment'
import { finishDelivery, NOT_FINISHED, NOT_FINISHED_MS, recordDelivery } from '~/github/connection.server'
import { MAX_BODY_BYTES, SMALL_BODY_BYTES } from '~/github/delivery.server'
import { PushPayload } from '~/github/payload'
import { isSigned, readSignature } from '~/github/signature.server'
import { resetToolCallRateLimit } from '~/mcp/rateLimit'
import { getStory } from '~/mcp/tools/getStory'
import { listStories } from '~/mcp/tools/listStories'
import { action as githubAction } from '~/routes/api.github.$projectId'
import { loader as restStories } from '~/routes/api.projects.$projectId.stories'
import { loader as boardLoader } from '~/routes/tracker.$projectId'
import { loader as commentsLoader } from '~/routes/tracker.$projectId_.comments'
import { loader as historyLoader } from '~/routes/tracker.$projectId_.history'
import { loader as searchLoader } from '~/routes/tracker.$projectId_.search'
import { action as settingsAction, loader as settingsLoader } from '~/routes/tracker.$projectId_.settings'
import { apiKeyStorageFields } from '~/utils/api-auth.server'
import { jsonToFormData } from '~/utils/deserialise'
import { moveStory } from '~/utils/move-story.server'
import { GITHUB_DELIVERIES_PER_MINUTE, GITHUB_FAILURES_PER_MINUTE } from '~/utils/rateLimit.server'
import { userActor } from '~/utils/story-events.server'
import { applyStoryState } from '~/utils/story-state'
import { searchStories } from '~/utils/story-search.server'
import { createTrackerDb } from '~/utils/tracker-db.server'
import { sessionCookie, testContext } from './context'
import { createTestDb } from './d1'
import { pingPayload, pullPayload, pushPayload, sha } from './github-payloads'
import { errorOf, mcpContext, okOf, runTool } from './mcp'

// The AWS SDK doesn't load under vitest; email is unconfigured here anyway
vi.mock('@aws-sdk/client-ses', () => ({ SESClient: class {}, SendEmailCommand: class {} }))

const WHO = ['owner', 'member', 'viewer'] as const
type Who = (typeof WHO)[number]

let test: Awaited<ReturnType<typeof createTestDb>>
let prisma: PrismaClient
let context: AppLoadContext
let projectId = ''
let secret = ''
const users = {} as Record<Who, { id: string; email: string; cookie: string }>
const later: Promise<unknown>[] = []
const boardsTold: string[] = []

beforeAll(async () => {
	test = await createTestDb()
	prisma = test.prisma
	context = testContext(test.db)
	Object.assign(context.cloudflare.ctx, { waitUntil: (work: Promise<unknown>) => void later.push(work) })
	const board = (id: string) => ({ changed: async () => void boardsTold.push(id) })
	Object.assign(context.cloudflare.env, { BOARD_LIVE: { idFromName: (name: string) => name, get: board } })
	for (const who of WHO) {
		const user = await prisma.user.create({ data: { email: `${who}@example.com`, password: 'x' } })
		users[who] = { id: user.id, email: user.email, cookie: await sessionCookie(context, user) }
	}
})

afterAll(async () => {
	await prisma.$disconnect()
	await test.dispose()
})

beforeEach(async () => {
	resetToolCallRateLimit()
	projectId = await newProject()
	secret = await turnOn()
	boardsTold.length = 0
})
afterEach(() => vi.restoreAllMocks())

async function newProject(data: { isPublic?: boolean } = {}): Promise<string> {
	const project = await prisma.project.create({ data: { name: 'Acme', userId: users.owner.id, ...data } })
	await prisma.projectMember.createMany({ data: WHO.map(role => ({ projectId: project.id, userId: users[role].id, role })) })
	return project.id
}

/** Everything the deliveries so far left running after their answers. */
async function settled(): Promise<void> {
	while (later.length > 0) await Promise.all(later.splice(0))
}

const Settings = z.object({ data: z.object({ type: z.string(), secret: z.string().optional(), error: z.string().optional() }) })
async function settings(type: string, who: Who = 'owner', id = projectId) {
	const request = new Request(`http://localhost/tracker/${id}/settings`, {
		method: 'POST',
		headers: { Cookie: users[who].cookie },
		body: jsonToFormData({ type }),
	})
	return Settings.parse(await settingsAction({ request, params: { projectId: id }, context })).data
}
const turnOn = async (id = projectId) => z.string().parse((await settings('connectGitHub', 'owner', id)).secret)

const settingsPage = () =>
	settingsLoader({
		request: new Request(`http://localhost/tracker/${projectId}/settings`, { headers: { Cookie: users.owner.cookie } }),
		params: { projectId },
		context,
	})

const sign = (body: string, key: string) => `sha256=${createHmac('sha256', key).update(body).digest('hex')}`

/** Sends a body as GitHub does. */
async function post(body: string, headers: Record<string, string> = {}, id = projectId): Promise<Response> {
	const request = new Request(`http://localhost/api/github/${id}`, {
		method: 'POST',
		headers: {
			'Content-Type': 'application/json',
			'User-Agent': 'GitHub-Hookshot/044aadd',
			'X-GitHub-Delivery': randomUUID(),
			'X-GitHub-Event': 'push',
			'X-Hub-Signature-256': sign(body, secret),
			...headers,
		},
		body,
	})
	try {
		return await githubAction({ request, params: { projectId: id }, context })
	} catch (thrown) {
		if (thrown instanceof Response) return thrown
		throw thrown
	}
}

/** Delivers an event, signed, and waits until it has been dealt with. */
async function deliver(event: 'push' | 'pull_request' | 'ping', payload: object): Promise<void> {
	expect((await post(JSON.stringify(payload), { 'X-GitHub-Event': event })).status).toBe(202)
	await settled()
}
const push = (...args: Parameters<typeof pushPayload>) => deliver('push', pushPayload(...args))
const pull = (...args: Parameters<typeof pullPayload>) => deliver('pull_request', pullPayload(...args))

let number = 0
interface StoryInput {
	number?: number
	state?: string
	type?: string
	points?: number
	proofUrl?: string
	pivotalId?: string
	description?: string
}
const addStory = (data: StoryInput = {}) =>
	prisma.story.create({
		data: { projectId, number: ++number, title: 'Tax', type: 'feature', state: 'started', iteration: 1, ...data },
	})
const saved = (id: string) =>
	prisma.story.findUniqueOrThrow({
		where: { id },
		select: {
			state: true,
			iteration: true,
			proofUrl: true,
			owners: true,
			comments: { orderBy: { createdAt: 'asc' }, select: { content: true, authorId: true, githubLogin: true } },
		},
	})
const stateOf = async (id: string) => (await saved(id)).state
const commentsOf = async (id: string) => (await saved(id)).comments.map(c => c.content)
const moves = (storyId: string) =>
	prisma.storyEvent.findMany({
		where: { storyId, field: 'state' },
		orderBy: { createdAt: 'asc' },
		select: { oldValue: true, newValue: true, actorLabel: true, actorUserId: true, actorKeyId: true },
	})
const lastDelivery = () => prisma.gitHubConnection.findUniqueOrThrow({ where: { projectId } })

describe('who may send deliveries', () => {
	it('checks signatures as in GitHub’s published example', async () => {
		const key = "It's a Secret to Everybody"
		const body = new TextEncoder().encode('Hello, World!')
		const good = 'sha256=757107ea0eb2509fc211221cce984b8a37570b6d7586c22c46f4379c8b043e17'
		const check = async (secret: string, bytes: Uint8Array<ArrayBuffer>, header: string | null) => {
			const signature = readSignature(header)
			return signature !== null && (await isSigned(secret, bytes, signature))
		}
		expect(await check(key, body, good)).toBe(true)
		expect(await check('another secret', body, good)).toBe(false)
		expect(await check(key, new TextEncoder().encode('Hello, World?'), good)).toBe(false)
		for (const bad of [
			null,
			'',
			good.slice(7),
			good.slice(0, -1),
			`${good}0`,
			good.replace('256', '1'),
			`${good.slice(0, -1)}8`,
		]) {
			expect(await check(key, body, bad), String(bad)).toBe(false)
		}
	})

	it('answers a bad signature, an unknown project and one with this off the same way, and does nothing', async () => {
		const story = await addStory()
		const off = await newProject()
		const body = JSON.stringify(pushPayload([`[Finishes #${story.number}]`]))
		const refused = [
			await post(body, { 'X-Hub-Signature-256': sign(body, 'wrong') }),
			await post(body, { 'X-Hub-Signature-256': '' }),
			// Not JSON, which nobody without the secret gets to hear
			await post('{', { 'X-Hub-Signature-256': sign('{', 'wrong') }),
			await post(`${body} `, { 'X-Hub-Signature-256': sign(body, secret) }),
			await post(body, {}, 'no-such-project'),
			await post(body, {}, off),
			// Another project's own good secret
			await post(body, { 'X-Hub-Signature-256': sign(body, await turnOn(await newProject())) }),
		]
		const answers = await Promise.all(refused.map(async r => [r.status, await r.text()]))
		expect(new Set(answers.map(String)).size).toBe(1)
		expect(answers[0][0]).toBe(401)
		await settled()
		expect(await stateOf(story.id)).toBe('started')
		expect(await lastDelivery()).toMatchObject({ lastAt: null })
	})

	it('refuses a body over the limit, also when its length is a lie or missing', async () => {
		const story = await addStory()
		const payload = { ...pushPayload([`[Finishes #${story.number}]`]), padding: '' }
		const spare = MAX_BODY_BYTES - JSON.stringify(payload).length
		const refused = await post(JSON.stringify({ ...payload, padding: 'x'.repeat(spare + 1) }))
		expect(refused.status).toBe(413)
		expect(await refused.text()).toContain('none of its stories moved')
		await settled()
		expect(await stateOf(story.id)).toBe('started')

		const endless = await postEndless({ 'X-Hub-Signature-256': sign('', 'wrong') })
		expect(endless.answer.status).toBe(413)
		expect(endless.pulled() * CHUNK_BYTES).toBeLessThanOrEqual(MAX_BODY_BYTES + CHUNK_BYTES)

		await deliver('push', { ...payload, padding: 'x'.repeat(spare) })
		expect(await stateOf(story.id)).toBe('finished')
	})

	it('reads little enough of many large posts at once to fit in a Worker', async () => {
		const posts = await Promise.all(Array.from({ length: 40 }, () => postEndless({ 'X-Hub-Signature-256': sign('', 'wrong') })))
		const read = posts.reduce((total, sent) => total + sent.pulled() * CHUNK_BYTES, 0)
		expect(read).toBeLessThan(50 * 1024 * 1024)
	})

	const CHUNK_BYTES = 64 * 1024
	/** Sends a body that never ends, a piece at a time. */
	async function postEndless(headers: Record<string, string>) {
		const chunk = new Uint8Array(CHUNK_BYTES)
		let pulled = 0
		const body = new ReadableStream<Uint8Array>(
			{
				pull: controller => {
					pulled++
					controller.enqueue(chunk)
				},
			},
			{ highWaterMark: 0 },
		)
		// Node needs duplex to send a stream
		const init = { method: 'POST', headers, body, duplex: 'half' }
		const request = new Request(`http://localhost/api/github/${projectId}`, init)
		return { answer: await githubAction({ request, params: { projectId }, context }), pulled: () => pulled }
	}

	it('reads nothing of a body without a signature', async () => {
		const unsigned: Record<string, string>[] = [
			{},
			{ 'X-Hub-Signature-256': 'nope' },
			{ 'X-Hub-Signature': `sha1=${'0'.repeat(40)}` },
		]
		for (const headers of unsigned) {
			const { answer, pulled } = await postEndless(headers)
			expect(answer.status).toBe(401)
			expect(pulled()).toBe(0)
		}
	})

	it('takes good deliveries from an address that also sends bad ones, as GitHub’s do', async () => {
		const GITHUB = { 'cf-connecting-ip': '192.30.252.1' }
		const small = JSON.stringify(pingPayload())
		const large = JSON.stringify({ ...pingPayload(), padding: 'x'.repeat(SMALL_BODY_BYTES) })
		const send = async (body: string, key: string, ip = GITHUB) =>
			(await post(body, { ...ip, 'X-GitHub-Event': 'ping', 'X-Hub-Signature-256': sign(body, key) })).status

		// Good ones count for nothing against the address
		for (let i = 0; i < GITHUB_FAILURES_PER_MINUTE; i++) expect(await send(small, secret)).toBe(202)
		for (let i = 0; i < GITHUB_FAILURES_PER_MINUTE - 1; i++) expect(await send(small, 'wrong')).toBe(401)
		expect(await send(large, secret)).toBe(202)
		expect(await send(large, 'wrong')).toBe(401)

		// Bad ones past the limit still cost no more than a small body each, and block nobody's usual push
		expect(await send(large, 'wrong')).toBe(429)
		for (let i = 0; i < 100; i++) expect(await send(small, 'wrong')).toBe(401)
		expect(await send(small, secret)).toBe(202)
		expect(await send(large, secret)).toBe(429)
		expect(await send(large, secret, { 'cf-connecting-ip': '192.30.252.2' })).toBe(202)
		await settled()
	})

	it('limits a project’s good deliveries, and nobody without its secret can use them up', async () => {
		const body = JSON.stringify(pingPayload())
		const send = async (key: string) =>
			(await post(body, { 'X-GitHub-Event': 'ping', 'X-Hub-Signature-256': sign(body, key) })).status
		for (let i = 0; i < GITHUB_DELIVERIES_PER_MINUTE; i++) expect(await send('wrong')).toBe(401)
		for (let i = 0; i < GITHUB_DELIVERIES_PER_MINUTE; i++) expect(await send(secret)).toBe(202)
		expect(await send(secret)).toBe(429)
		await settled()
	})
})

describe('settings', () => {
	it('shows the secret once, keeps it out of the database, and says how the last delivery went', async () => {
		expect(secret).toMatch(/^[0-9a-f]{64}$/)
		const { secretSalt } = await lastDelivery()
		expect(secretSalt).not.toBe(secret)
		const page = await settingsPage()
		expect(page.githubPayloadUrl).toBe(`http://localhost/api/github/${projectId}`)
		expect(page.github).toEqual({ lastAt: null, lastEvent: null, lastError: null, isRunning: false })
		expect(JSON.stringify(page)).not.toContain(secret)
		expect(JSON.stringify(page)).not.toContain(secretSalt)

		await deliver('ping', pingPayload())
		expect((await settingsPage()).github).toEqual({
			lastAt: expect.any(Date),
			lastEvent: 'ping',
			lastError: null,
			isRunning: false,
		})
	})

	it('says a delivery arrived while its stories move, and only calls it unfinished once it can’t finish any more', async () => {
		const story = await addStory()
		const db = context.cloudflare.env.DB
		// The work stops at its first write to the story, as when Cloudflare cuts it off
		const cutOff = new Proxy(db, {
			get(target, prop) {
				if (prop !== 'prepare') return Reflect.get(target, prop)
				return (sql: string) => (sql.includes('StoryGitHubRef') ? { bind: () => hangs } : target.prepare(sql))
			},
		})
		const hangs = { all: () => new Promise(() => {}), raw: () => new Promise(() => {}), run: () => new Promise(() => {}) }
		context.cloudflare.env.DB = cutOff
		const answer = await post(JSON.stringify(pushPayload([`[Finishes #${story.number}]`]))).finally(() => {
			context.cloudflare.env.DB = db
		})
		expect(answer.status).toBe(202)
		later.length = 0

		const running = { lastEvent: 'push', lastError: null, isRunning: true }
		expect((await settingsPage()).github).toMatchObject(running)
		const arrived = async (ago: number) =>
			prisma.gitHubConnection.update({ where: { projectId }, data: { lastAt: new Date(Date.now() - ago) } })
		await arrived(NOT_FINISHED_MS - 5_000)
		expect((await settingsPage()).github).toMatchObject(running)
		await arrived(NOT_FINISHED_MS)
		expect((await settingsPage()).github).toMatchObject({
			lastEvent: 'push',
			lastError: 'Not finished. Redeliver it from GitHub.',
			isRunning: false,
		})
		// By then whatever it had claimed, up to its last second, is free again
		expect(NOT_FINISHED_MS).toBeGreaterThanOrEqual(30_000 + ABANDONED_MS)

		await push([`[Finishes #${story.number}]`])
		expect((await settingsPage()).github).toMatchObject({ lastError: null, isRunning: false })
	})

	it('keeps showing the last delivery when the one before it ends later', async () => {
		const { secretSalt } = await lastDelivery()
		const [first, second] = [new Date(1_000), new Date(2_000)]
		await recordDelivery(prisma, projectId, secretSalt, { event: 'push', error: NOT_FINISHED, at: first })
		await recordDelivery(prisma, projectId, secretSalt, { event: 'pull_request', error: NOT_FINISHED, at: second })
		await finishDelivery(prisma, projectId, secretSalt, { error: null, at: first })
		expect(await lastDelivery()).toMatchObject({ lastEvent: 'pull_request', lastError: NOT_FINISHED })
		await finishDelivery(prisma, projectId, secretSalt, { error: null, at: second })
		expect(await lastDelivery()).toMatchObject({ lastEvent: 'pull_request', lastError: null, lastAt: second })
	})

	it('says what is wrong with a delivery it can’t read', async () => {
		const form = `payload=${encodeURIComponent(JSON.stringify(pushPayload([])))}`
		expect((await post(form, { 'Content-Type': 'application/x-www-form-urlencoded' })).status).toBe(415)
		expect((await lastDelivery()).lastError).toContain('application/json')
		for (const body of ['{', '[]', '{"ref":"refs/heads/main"}']) expect((await post(body)).status).toBe(400)
		expect((await lastDelivery()).lastError).toBe('Not a payload GitHub sends.')
		// One we don't read is no fault
		expect((await post('{}', { 'X-GitHub-Event': 'issues' })).status).toBe(202)
		await settled()
		expect(await lastDelivery()).toMatchObject({ lastEvent: 'issues', lastError: null })
	})

	it('replaces the secret, turns off and on again, and keeps what stories have heard', async () => {
		const story = await addStory()
		const message = `[Finishes #${story.number}]`
		await push([message])
		const old = secret
		expect((await settings('connectGitHub')).type).toBe('error')

		secret = z.string().parse((await settings('renewGitHubSecret')).secret)
		expect(secret).not.toBe(old)
		expect((await lastDelivery()).lastAt).toBeNull()
		const body = JSON.stringify(pingPayload())
		expect((await post(body, { 'X-Hub-Signature-256': sign(body, old) })).status).toBe(401)
		await deliver('ping', pingPayload())

		await settings('disconnectGitHub')
		expect((await post(body)).status).toBe(401)
		expect((await settings('renewGitHubSecret')).type).toBe('error')
		expect((await settingsPage()).github).toBeNull()

		secret = await turnOn()
		await push([message])
		expect(await commentsOf(story.id)).toHaveLength(1)
	})

	it('doesn’t credit a new secret with a delivery the old one signed', async () => {
		const { secretSalt } = await lastDelivery()
		await settings('renewGitHubSecret')
		await recordDelivery(prisma, projectId, secretSalt, { event: 'push', error: null, at: new Date() })
		expect(await lastDelivery()).toMatchObject({ lastAt: null, lastEvent: null })
	})

	it('is for owners', async () => {
		for (const who of ['member', 'viewer'] as const) {
			for (const type of ['connectGitHub', 'renewGitHubSecret', 'disconnectGitHub']) {
				const refused = await settings(type, who).catch((thrown: unknown) => thrown)
				expect(refused instanceof Response && refused.status).toBe(403)
			}
		}
		expect((await settingsPage()).github).not.toBeNull()
	})
})

describe('a push', () => {
	it('finishes the story as whoever pushed, with a comment, on open boards and in our own webhooks', async () => {
		await prisma.webhook.create({ data: { projectId, slot: 1, url: 'https://receiver.example/hook', secret: 'whsec_x' } })
		const sent: unknown[] = []
		vi.spyOn(globalThis, 'fetch').mockImplementation(async (_url, init) => {
			sent.push(JSON.parse(String(init?.body)))
			return new Response(null, { status: 204 })
		})
		const story = await addStory()
		await push([`[Finishes #${story.number}] Round tax\n\nAna <ana.private@example.com>`])

		const id = sha(`[Finishes #${story.number}] Round tax\n\nAna <ana.private@example.com>`)
		const content = `[${id.slice(0, 7)}](https://github.com/acme/web/commit/${id}) \\[Finishes #${story.number}\\] Round tax, Ana Lopez`
		expect(await saved(story.id)).toMatchObject({
			state: 'finished',
			proofUrl: null,
			// A login proves nothing about an account here
			owners: [],
			comments: [{ content, authorId: null, githubLogin: 'octocat' }],
		})
		expect(await moves(story.id)).toEqual([
			{ oldValue: 'started', newValue: 'finished', actorLabel: 'github:octocat', actorUserId: null, actorKeyId: null },
		])
		expect(boardsTold).toEqual([projectId])
		const actor = { type: 'github', name: 'octocat' }
		expect(sent).toMatchObject([
			{ event: 'story.state_changed', actor, changes: [{ field: 'state', from: 'started', to: 'finished' }] },
			{ event: 'comment.added', actor, comment: { content } },
		])

		const ctx = await mcpContext(prisma, users.member, `agent ${randomUUID()}`)
		expect(okOf(await runTool(getStory, { projectId, storyId: story.id }, ctx))).toMatchObject({
			comments: [{ author: 'octocat (GitHub)' }],
			history: [{ actor: 'octocat', actorType: 'github' }],
		})
		const everything = JSON.stringify([await prisma.comment.findMany(), await prisma.storyEvent.findMany(), sent])
		expect(everything).not.toContain('private@example.com')
	})

	it.each([
		// A plain number starts what isn't started, as in Pivotal, but takes nothing out of the icebox
		['[#N]', 'unstarted', 'started'],
		['[#N]', 'unscheduled', 'unscheduled'],
		['[#N]', 'rejected', 'rejected'],
		['[#N]', 'finished', 'finished'],
		['[Finishes #N]', 'unscheduled', 'finished'],
		['[Finishes #N]', 'unstarted', 'finished'],
		['[Finishes #N]', 'rejected', 'finished'],
		['[Finishes #N]', 'delivered', 'delivered'],
		['[Finishes #N]', 'accepted', 'accepted'],
		['[Delivers #N]', 'started', 'delivered'],
		['[Delivers #N]', 'finished', 'delivered'],
		['[Delivers #N]', 'accepted', 'accepted'],
		// Someone decided against it, so only someone looking at it reopens it
		['[#N]', 'closed', 'closed'],
		['[Finishes #N]', 'closed', 'closed'],
		['[Delivers #N]', 'closed', 'closed'],
		['Revert "[Finishes #N] Tax"', 'started', 'started'],
	])('%s on a story that is %s leaves it %s, linked', async (text, state, to) => {
		const iteration = state === 'unscheduled' ? null : 1
		const story = await prisma.story.create({
			data: { projectId, number: ++number, title: 'Tax', type: 'feature', state, iteration },
		})
		await push([text.replace('#N', `#${story.number}`)])
		const after = await saved(story.id)
		expect(after.state).toBe(to)
		expect(after.iteration === null).toBe(to === 'unscheduled')
		expect(after.comments).toHaveLength(1)
		expect(await moves(story.id)).toHaveLength(state === to ? 0 : 1)
	})

	it('ignores GitHub’s own "Fixes #12", which means an issue', async () => {
		const story = await addStory()
		await push([`Fixes #${story.number}`, `Closes #${story.number}`])
		expect(await saved(story.id)).toMatchObject({ state: 'started', comments: [] })
	})

	it('ignores numbers no story here has, and other projects’ stories', async () => {
		const story = await addStory()
		const elsewhere = await prisma.story.create({
			data: { projectId: await newProject(), number: 9001, title: 'Theirs', type: 'bug', state: 'started' },
		})
		await push([`[Finishes #9001 #${story.number} #2147483647 #9999999999]`])
		expect(await stateOf(story.id)).toBe('finished')
		expect(await saved(elsewhere.id)).toMatchObject({ state: 'started', comments: [] })
		expect((await lastDelivery()).lastError).toBeNull()
	})

	it('counts on the default branch only, and not when history was rewritten', async () => {
		const story = await addStory()
		const commits = [`[Finishes #${story.number}]`]
		await push(commits, { branch: 'tax' })
		await push(commits, { branch: 'feature/main' })
		await push(commits, { created: true })
		await push(commits, { forced: true })
		await push(commits, { deleted: true })
		expect(await saved(story.id)).toMatchObject({ state: 'started', comments: [] })

		// Pushed to a branch before, so GitHub calls it not distinct when it is merged
		await push([{ message: commits[0], distinct: false }])
		expect(await stateOf(story.id)).toBe('finished')
	})

	it('counts each commit once, however often and wherever it arrives', async () => {
		const story = await addStory()
		const first = `[Finishes #${story.number}] First`
		await push([first])
		await prisma.story.update({ where: { id: story.id }, data: { state: 'rejected' } })
		await push([first])
		await push([first], { repo: { id: 2, name: 'fork' } })
		expect(await saved(story.id)).toMatchObject({ state: 'rejected', comments: [{}] })

		await push([first, `[#${story.number}] Second`])
		expect(await stateOf(story.id)).toBe('rejected')
		const comments = await commentsOf(story.id)
		expect(comments).toHaveLength(2)
		expect(comments[1]).toContain('Second')
		expect(comments[1]).not.toContain('First')
	})

	it('counts once when the same delivery arrives several times at the same moment', async () => {
		const stories = [await addStory(), await addStory()]
		const payload = JSON.stringify(pushPayload(stories.map(s => `[Finishes #${s.number}]`)))
		const answers = await Promise.all(Array.from({ length: 6 }, () => post(payload)))
		expect(answers.map(a => a.status)).toEqual(Array(6).fill(202))
		await settled()
		for (const story of stories) {
			expect(await commentsOf(story.id)).toHaveLength(1)
			expect(await moves(story.id)).toHaveLength(1)
		}
		expect((await lastDelivery()).lastError).toBeNull()
	})

	it('moves a story once when a merge and its push arrive together', async () => {
		for (let round = 0; round < 5; round++) {
			const story = await addStory()
			const title = `[Finishes #${story.number}] Tax`
			await Promise.all([push([`${title} (#7)`]), pull('closed', { title, merged: true, number: 100 + round })])
			expect(await moves(story.id)).toHaveLength(1)
			expect(await commentsOf(story.id)).toHaveLength(2)
		}
	})

	it('moves unestimated features, as the board does', async () => {
		const story = await addStory({ state: 'unstarted' })
		await push([`[Finishes #${story.number}]`])
		expect(await stateOf(story.id)).toBe('finished')
	})

	it('puts a push’s commits in one comment, and keeps a huge push within its queries', async () => {
		const [first] = await prisma.story.createManyAndReturn({
			data: Array.from({ length: 300 }, (_, i) => ({
				projectId,
				number: 1000 + i,
				title: 'Tax',
				type: 'feature',
				state: 'unscheduled',
			})),
		})
		const messages = Array.from({ length: 2048 }, (_, i) => `[Finishes #${1000 + (i % 300)}] Commit ${i}`)
		const busy = Array.from({ length: 500 }, (_, i) => `[#1000] Busy ${i}`)

		let statements = 0
		const counted = new Proxy(test.db, {
			get(target, prop) {
				if (prop === 'prepare') statements++
				const value: unknown = Reflect.get(target, prop)
				return typeof value === 'function' ? value.bind(target) : value
			},
		})
		const client = new PrismaClient({ adapter: new PrismaD1(counted) })
		try {
			const problem = await applyPush(client, projectId, PushPayload.parse(pushPayload(messages)))
			expect(problem).toBe(`Only ${MAX_STORIES} stories updated, ${300 - MAX_STORIES} left out.`)
			expect(statements).toBeGreaterThan(MAX_STORIES)
			expect(statements).toBeLessThan(800)
			expect(await prisma.story.count({ where: { projectId, state: 'finished' } })).toBe(MAX_STORIES)

			statements = 0
			await applyPush(
				client,
				projectId,
				PushPayload.parse(pushPayload([...busy, '[Finishes #1000] Oldest', ...busy.map(m => `${m}!`)])),
			)
			expect(statements).toBeLessThan(40)
		} finally {
			await client.$disconnect()
		}
		expect(await stateOf(first.id)).toBe('finished')
		const [comment, ...more] = await commentsOf(first.id)
		expect(more).toEqual([])
		const lines = comment.split('\n')
		expect(lines).toHaveLength(MAX_LISTED + 1)
		expect(lines[0]).toContain('Oldest')
		expect(lines.at(-2)).toContain('Busy 499!')
		expect(lines.at(-1)).toBe(`- and ${1001 - MAX_LISTED} more`)
	})
})

describe('an old Pivotal id', () => {
	const ID = 187000109
	const note = (id: number) => `Body\n\n---\n\n[Pivotal #${id}](https://www.pivotaltracker.com/story/show/${id}).`

	it('names its story in a commit, filled in yet or not, with the same words', async () => {
		const [filled, unfilled, linked] = [
			await addStory({ pivotalId: String(ID) }),
			await addStory({ description: note(ID + 1) }),
			await addStory({ state: 'unstarted', pivotalId: String(ID + 2) }),
		]
		await push([`[Finishes #${ID}] Tax`, `[#${ID + 1} delivered]`, `[#${ID + 2}] More`, `[Finishes #${ID + 3}] Not imported`])
		expect([await stateOf(filled.id), await stateOf(unfilled.id), await stateOf(linked.id)]).toEqual([
			'finished',
			'delivered',
			'started',
		])
		expect((await commentsOf(filled.id))[0]).toContain(`\\[Finishes #${ID}\\] Tax, Ana Lopez`)
		expect((await lastDelivery()).lastError).toBeNull()
	})

	it('names it in a pull request too, which becomes its proof', async () => {
		const story = await addStory({ pivotalId: String(ID) })
		await pull('opened', { title: 'Tax', body: `[Finishes #${ID}]` })
		expect(await saved(story.id)).toMatchObject({
			state: 'finished',
			proofUrl: 'https://github.com/acme/web/pull/7',
			comments: [{}],
		})
	})

	it('does nothing in a sentence, a revert or another project', async () => {
		const story = await addStory({ pivotalId: String(ID) })
		await prisma.story.create({
			data: {
				projectId: await newProject(),
				number: 1,
				title: 'Theirs',
				type: 'bug',
				state: 'started',
				pivotalId: String(ID + 1),
			},
		})
		await push([`Fixes #${ID}`, `See #${ID} and #${ID + 1}`, `[Finishes #${ID + 1}]`])
		expect(await saved(story.id)).toMatchObject({ state: 'started', comments: [] })
		expect(await prisma.story.count({ where: { state: 'started', pivotalId: String(ID + 1) } })).toBe(1)
		await push([`Revert "[Finishes #${ID}] Tax"`])
		expect(await stateOf(story.id)).toBe('started')
	})

	it('loses to a story with that number here, and the first of two copies wins', async () => {
		const [numbered, imported] = [await addStory({ number: ID }), await addStory({ pivotalId: String(ID) })]
		const [first, copy] = [await addStory({ description: note(ID + 5) }), await addStory({ pivotalId: String(ID + 5) })]
		await push([`[Finishes #${ID} #${ID + 5}]`])
		expect([await stateOf(numbered.id), await stateOf(imported.id)]).toEqual(['finished', 'started'])
		expect([await stateOf(first.id), await stateOf(copy.id)]).toEqual(['finished', 'started'])
		expect(await commentsOf(copy.id)).toEqual([])
	})

	it('counts once with the story’s number here, in one commit or several', async () => {
		const story = await addStory({ pivotalId: String(ID) })
		await push([`[#${story.number}] First`, `[#${ID}] Second`, `[#${story.number}] [Finishes #${ID}] Third`])
		expect(await stateOf(story.id)).toBe('finished')
		const [comment, ...more] = await commentsOf(story.id)
		expect(more).toEqual([])
		expect(comment).toMatch(/^3 commits by Ana Lopez\n/)
		expect(comment.match(/First|Second|Third/g)).toEqual(['First', 'Second', 'Third'])
		expect(await moves(story.id)).toHaveLength(1)

		const pulled = await addStory({ pivotalId: String(ID + 1) })
		await pull('opened', { title: `[#${pulled.number}]`, body: `[Delivers #${ID + 1}]` })
		expect(await saved(pulled.id)).toMatchObject({ state: 'delivered', comments: [{}] })
	})
})

describe('a pull request', () => {
	const PROOF = 'https://github.com/acme/web/pull/7'

	it('moves the story on opening, becomes its proof, and is mentioned once', async () => {
		const story = await addStory({ state: 'unstarted' })
		const title = 'Round tax'
		const body = `Rounds it.\r\n\r\n[Finishes #${story.number}]`
		await pull('opened', { title, body })
		const comment = {
			content: `[Pull request #7](${PROOF}) Round tax, ana-l`,
			authorId: null,
			githubLogin: 'octocat',
		}
		expect(await saved(story.id)).toMatchObject({ state: 'finished', proofUrl: PROOF, comments: [comment] })

		// Rejected in review, then merged with the changes asked for
		await prisma.story.update({ where: { id: story.id }, data: { state: 'rejected' } })
		await pull('opened', { title, body })
		expect(await stateOf(story.id)).toBe('rejected')
		await pull('closed', { title, body, merged: true })
		expect(await saved(story.id)).toMatchObject({ state: 'finished', comments: [comment] })
		await prisma.story.update({ where: { id: story.id }, data: { state: 'rejected' } })
		await pull('closed', { title, body, merged: true })
		expect(await stateOf(story.id)).toBe('rejected')
	})

	it('reads one merged without having been seen before', async () => {
		const story = await addStory()
		await pull('closed', { title: `[Delivers #${story.number}]`, merged: true })
		expect(await saved(story.id)).toMatchObject({ state: 'delivered', proofUrl: PROOF, comments: [{}] })
	})

	it('keeps a proof link the story has', async () => {
		const story = await addStory({ proofUrl: 'https://preview.example.com' })
		await pull('opened', { title: `[#${story.number}]` })
		expect(await saved(story.id)).toMatchObject({ state: 'started', proofUrl: 'https://preview.example.com', comments: [{}] })
	})

	it('waits for a draft to be ready, and ignores one closed unmerged or merely edited', async () => {
		const story = await addStory()
		const title = `[Finishes #${story.number}]`
		await pull('opened', { title, draft: true })
		await pull('edited', { title })
		await pull('synchronize', { title })
		await pull('closed', { title, merged: false })
		expect(await saved(story.id)).toMatchObject({ state: 'started', proofUrl: null, comments: [] })
		await pull('ready_for_review', { title })
		expect(await saved(story.id)).toMatchObject({ state: 'finished', comments: [{}] })
	})

	it('listens to a stranger’s pull request only once someone merges it', async () => {
		const story = await addStory()
		const title = `[Finishes #${story.number}]`
		for (const association of ['NONE', 'CONTRIBUTOR', 'FIRST_TIME_CONTRIBUTOR']) {
			await pull('opened', { title, association, headRepoId: 99 })
			await pull('opened', { title, association, headRepoId: null })
		}
		expect(await saved(story.id)).toMatchObject({ state: 'started', proofUrl: null, comments: [] })
		await pull('closed', { title, association: 'NONE', headRepoId: 99, merged: true })
		expect(await stateOf(story.id)).toBe('finished')

		const [forked, branched] = [await addStory(), await addStory()]
		await pull('opened', { title: `[Finishes #${forked.number}]`, association: 'COLLABORATOR', headRepoId: 99, number: 8 })
		// GitHub calls someone whose membership is hidden a contributor; a branch here takes push access
		await pull('opened', { title: `[Finishes #${branched.number}]`, association: 'CONTRIBUTOR', number: 9 })
		expect([await stateOf(forked.id), await stateOf(branched.id)]).toEqual(['finished', 'finished'])
	})
})

describe('when things go wrong or change halfway', () => {
	it('never moves a story someone else has just moved on', async () => {
		const story = await addStory()
		const db = createTrackerDb(prisma, projectId, { movesFrom: ['started'] })
		const before = await db.getStoryState(story.id)
		if (!before) throw new Error('story is gone')
		await prisma.story.update({ where: { id: story.id }, data: { state: 'accepted', acceptedAt: new Date() } })
		await applyStoryState(db, story.id, before, 'finished')
		expect(await stateOf(story.id)).toBe('accepted')
		expect(await moves(story.id)).toEqual([])
	})

	it('gives a commit back when it fails, so redelivering it finishes the job', async () => {
		const story = await addStory()
		const run = vi.fn(async () => {})
		await expect(
			oncePerRef(prisma, story.id, ['a', 'b'], async () => {
				throw new Error('D1 is overloaded')
			}),
		).rejects.toThrow('overloaded')
		await oncePerRef(prisma, story.id, ['a'], run)
		await oncePerRef(prisma, story.id, ['a', 'b'], run)
		await oncePerRef(prisma, story.id, ['a', 'b'], run)
		expect(run.mock.calls).toEqual([[new Set(['a'])], [new Set(['b'])]])
	})

	it('finishes a delivery that was cut off, once, when it is sent again a minute later', async () => {
		const story = await addStory()
		const payload = PushPayload.parse(pushPayload([`[Finishes #${story.number}] Tax`, `[#${story.number}] More tax`]))
		// Cut off between claiming the commits and moving the story: neither a result nor an error
		const cutOff = new Proxy(prisma, {
			get(target, prop) {
				return prop === 'project' ? { findUniqueOrThrow: () => new Promise(() => {}) } : Reflect.get(target, prop)
			},
		})
		await prisma.story.update({ where: { id: story.id }, data: { state: 'unscheduled', iteration: null } })
		void applyPush(cutOff, projectId, payload)
		await vi.waitFor(async () => expect(await prisma.storyGitHubRef.count({ where: { storyId: story.id } })).toBe(2))

		await applyPush(prisma, projectId, payload)
		expect(await saved(story.id)).toMatchObject({ state: 'unscheduled', comments: [] })

		await prisma.storyGitHubRef.updateMany({
			where: { storyId: story.id },
			data: { claimedAt: new Date(Date.now() - ABANDONED_MS) },
		})
		await Promise.all(Array.from({ length: 4 }, () => applyPush(prisma, projectId, payload)))
		expect(await saved(story.id)).toMatchObject({ state: 'finished', comments: [{}] })
		expect(await moves(story.id)).toHaveLength(1)

		// Done is done, however old
		await prisma.storyGitHubRef.updateMany({ where: { storyId: story.id }, data: { claimedAt: new Date(0) } })
		await applyPush(prisma, projectId, payload)
		expect(await commentsOf(story.id)).toHaveLength(1)
	})

	it('claims what was cut off together with what is new', async () => {
		const story = await addStory()
		await prisma.storyGitHubRef.createMany({
			data: [
				{ storyId: story.id, ref: 'cut off', claimedAt: new Date(0) },
				{ storyId: story.id, ref: 'done', claimedAt: new Date(0), doneAt: new Date(0) },
				{ storyId: story.id, ref: 'being done', claimedAt: new Date() },
			],
		})
		const run = vi.fn(async () => {})
		await oncePerRef(prisma, story.id, ['cut off', 'done', 'being done', 'new'], run)
		expect(run.mock.calls).toEqual([[new Set(['cut off', 'new'])]])
	})

	it('says in settings when a story could not be updated, and still updates the others', async () => {
		vi.spyOn(console, 'error').mockImplementation(() => {})
		const stories = [await addStory(), await addStory()]
		const payload = pushPayload([`[Finishes #${stories[0].number} #${stories[1].number}]`])
		const create = prisma.comment.create.bind(prisma.comment)
		const failing = new Proxy(prisma, {
			get(target, prop) {
				if (prop !== 'comment') return Reflect.get(target, prop)
				return {
					create: (args: Parameters<typeof create>[0]) =>
						args.data.storyId === stories[0].id ? Promise.reject(new Error('D1 is overloaded')) : create(args),
				}
			},
		})
		expect(await applyPush(failing, projectId, PushPayload.parse(payload))).toBe('1 story not updated. Redeliver it from GitHub.')
		expect(await commentsOf(stories[0].id)).toEqual([])
		expect(await commentsOf(stories[1].id)).toHaveLength(1)

		await deliver('push', payload)
		expect(await commentsOf(stories[0].id)).toHaveLength(1)
		expect(await commentsOf(stories[1].id)).toHaveLength(1)
		expect(await moves(stories[0].id)).toHaveLength(1)
	})
})

describe('a public board’s visitors', () => {
	/** All a visitor can load about a story, or the same as someone on the project. */
	async function seen(storyId: string, who: Who | null, search = '') {
		const headers = new Headers(who ? { Cookie: users[who].cookie } : {})
		const params = { projectId }
		const at = (path: string) => new Request(`http://localhost/tracker/${projectId}${path}`, { headers })
		const [board, comments, history] = await Promise.all([
			boardLoader({ request: at(search), params, context }),
			commentsLoader({ request: at(`/comments?story=${storyId}`), params, context }),
			historyLoader({ request: at(`/history?story=${storyId}`), params, context }),
		])
		if (board instanceof Response) throw new Error('no board')
		return { board: board.data, comments: comments.data.comments, history: history.data.entries }
	}

	it('see that GitHub was involved, not the commit, its author, or a private repository’s name', async () => {
		projectId = await newProject({ isPublic: true })
		secret = await turnOn()
		const story = await addStory()
		const repo = { name: 'Secret-Plans', isPrivate: true }
		await push([`[#${story.number}] Buy Initech quietly`], { repo })
		await pull('opened', { title: `[Finishes #${story.number}] Buy Initech quietly`, repo })

		const visitor = await seen(story.id, null)
		const all = JSON.stringify(visitor).toLowerCase()
		for (const hidden of ['initech', 'secret-plans', 'ana', 'octocat', 'github.com']) expect(all).not.toContain(hidden)
		expect(visitor.board.currentStories[0]).toMatchObject({ state: 'finished', proofUrl: null, commentCount: 1 })
		expect(visitor.comments.map(c => [c.author, c.content])).toEqual([[null, 'Mentioned on GitHub.']])
		expect(visitor.history.map(h => [h.field, h.actor, h.actorKind])).toEqual([
			['proofUrl', 'GitHub', 'github'],
			['state', 'GitHub', 'github'],
		])

		const viewer = await seen(story.id, 'viewer')
		expect(viewer.board.currentStories[0].proofUrl).toBe('https://github.com/acme/Secret-Plans/pull/7')
		expect(viewer.comments[0]).toMatchObject({ author: 'octocat (GitHub)', content: expect.stringContaining('Initech') })
		expect(viewer.history[0]).toMatchObject({ actor: 'octocat (GitHub)', newValue: expect.stringContaining('Secret-Plans') })
	})

	it('can’t search what a commit or pull request said, wrote or is called', async () => {
		projectId = await newProject({ isPublic: true })
		secret = await turnOn()
		const [open, done] = [await addStory(), await addStory({ state: 'accepted' })]
		await prisma.comment.create({ data: { storyId: open.id, content: 'Ask the walrus_club first', authorId: users.owner.id } })
		const repo = { name: 'Secret_Plans', isPrivate: true }
		await push([`[#${open.number}] [#${done.number}] Buy Initech_quietly at 50%off`], { repo })
		await pull('opened', { title: `[Finishes #${open.number}] Zeppelin`, repo })

		const Found = z.object({ rows: z.array(z.object({ number: z.number() })), total: z.number(), acceptedToo: z.number() })
		const find = async (query: string, who: Who | null) => {
			const headers = new Headers(who ? { Cookie: users[who].cookie } : {})
			const request = new Request(`http://localhost/tracker/${projectId}/search?${new URLSearchParams({ q: query })}`, {
				headers,
			})
			const { rows, total, acceptedToo } = Found.parse(await searchLoader({ request, params: { projectId }, context }))
			return { numbers: rows.map(r => r.number), total, acceptedToo }
		}
		const nothing = { numbers: [], total: 0, acceptedToo: 0 }
		const both = { numbers: [open.number, done.number], total: 2, acceptedToo: 0 }

		// The team finds it, so these words are there to be found
		expect(await find('initech', 'viewer')).toEqual({ numbers: [open.number], total: 1, acceptedToo: 1 })
		// A % or _ is looked up by a query of its own
		for (const word of ['secret_plans', '50%off', '_quietly'])
			expect(await find(word, 'viewer'), word).toMatchObject({ numbers: [open.number], acceptedToo: 1 })
		expect(await find('zeppelin', 'viewer')).toMatchObject({ numbers: [open.number] })
		const said = [
			'initech',
			'_quietly',
			'50%off',
			'secret_plans',
			'initech%',
			'"buy initech"',
			'zeppelin',
			'octocat',
			'pull',
			'acme',
		]
		for (const word of [
			...said,
			'commit',
			'github',
			'mentioned',
			'"github.com/acme"',
			sha(`[#${open.number}] [#${done.number}] Buy Initech_quietly at 50%off`).slice(0, 7),
		]) {
			expect(await find(word, null), word).toEqual(nothing)
			expect(await find(`${word} includedone:true`, null), word).toEqual(nothing)
		}
		for (const word of ['initech', '50%off', 'secret_plans']) {
			expect(await find(`-${word} includedone:true`, null)).toEqual(both)
			expect(await find(`(${word} OR nosuchword) includedone:true`, null)).toEqual(nothing)
			expect(await find(`tax -(${word} OR nosuchword) includedone:true`, null)).toEqual(both)
		}
		// What people wrote is theirs to find, and that there is a comment at all, as the card says
		for (const word of ['walrus', 'walrus_club'])
			expect(await find(word, null)).toEqual({ ...nothing, numbers: [open.number], total: 1 })
		expect(await find('has:comment includedone:true', null)).toEqual(both)
	})

	describe('and code names in commits', () => {
		const COMMIT = 'Rename Round_Tax in app/tax_rules.server.ts to *cents* for [WIP] <b> R&D @types/node a_b_c 100%_off'
		const NAMES = [
			'round_tax',
			'ROUND_TAX',
			'"round_tax in"',
			'app/tax_rules.server.ts',
			'tax_rules.server',
			'*cents*',
			'[WIP]',
			'<b>',
			'R&D',
			'@types/node',
			'a_b_c',
			'b_c',
			'100%_off',
			'%_off',
			'__init__.py',
			'feature/pull_name',
			'round_tax -nosuchword',
			'(round_tax OR nosuchword)',
			'round_tax a_b_c __init__.py',
		]
		// Each is found only if a _ or % stands for some other character
		const NEAR = ['round-tax', 'roundxtax', 'round_t_x', 'tax-rules.server', '100%%off', 'a_b%c']
		const Listed = z.object({
			stories: z.array(z.object({ number: z.number() })),
			totalCount: z.number(),
			acceptedNotShown: z.number().optional(),
		})
		const Found = z.object({ rows: z.array(z.object({ number: z.number() })), total: z.number(), acceptedToo: z.number() })
		type Answer = { numbers: number[]; total: number; acceptedToo?: number }

		const onBoard = async (query: string, cookie: string | null) => {
			resetToolCallRateLimit()
			const params = new URLSearchParams({ q: query, near: '1' })
			const request = new Request(`http://localhost/tracker/${projectId}/search?${params}`, {
				headers: new Headers(cookie ? { Cookie: cookie } : {}),
			})
			return searchLoader({ request, params: { projectId }, context })
		}
		const board = async (query: string, cookie: string | null): Promise<Answer> => {
			const { rows, total, acceptedToo } = Found.parse(await onBoard(query, cookie))
			return { numbers: rows.map(r => r.number), total, acceptedToo }
		}
		const answerOf = (page: unknown): Answer => {
			const { stories, totalCount, acceptedNotShown } = Listed.parse(page)
			return { numbers: stories.map(s => s.number), total: totalCount, acceptedToo: acceptedNotShown }
		}
		async function keyFor(user: { id: string; email: string }) {
			const key = `lt_${randomUUID()}`
			await prisma.apiKey.create({ data: { userId: user.id, name: key, ...(await apiKeyStorageFields(key)) } })
			const agent = await mcpContext(prisma, user, `${key} agent`)
			return {
				mcp: (args: Record<string, string>) => runTool(listStories, { projectId, ...args }, agent),
				rest: (args: Record<string, string>) => {
					resetToolCallRateLimit()
					const request = new Request(`http://localhost/api/x?${new URLSearchParams(args)}`, {
						headers: { Authorization: `Bearer ${key}` },
					})
					return restStories({ request, params: { projectId }, context })
				},
			}
		}
		const newStranger = async () => {
			const user = await prisma.user.create({ data: { email: `${randomUUID()}@example.com`, password: 'x' } })
			return { ...user, cookie: await sessionCookie(context, user) }
		}

		let open: { id: string; number: number }
		let done: { id: string; number: number }
		let written: { id: string; number: number }
		beforeEach(async () => {
			projectId = await newProject({ isPublic: true })
			secret = await turnOn()
			open = await addStory()
			done = await addStory({ state: 'accepted' })
			written = await addStory()
			await push([`[#${open.number}] [#${done.number}] ${COMMIT}`])
			await pull('opened', { title: `[#${open.number}] [#${done.number}] __init__.py from feature/pull_name` })
			// Escaped by a person, so it says what they typed
			await prisma.comment.create({ data: { storyId: written.id, content: 'Not round\\_tax', authorId: users.owner.id } })
		})

		it('find them for everyone on the project, on the board, MCP and REST', async () => {
			const found: Answer = { numbers: [open.number], total: 1, acceptedToo: 1 }
			const none: Answer = { numbers: [], total: 0, acceptedToo: 0 }
			for (const name of NAMES) expect(await board(name, users.viewer.cookie), name).toEqual(found)
			for (const name of NEAR) expect(await board(name, users.viewer.cookie), name).toEqual(none)
			for (const who of WHO) {
				const { mcp, rest } = await keyFor(users[who])
				const everywhere = async (query: string) => [
					await board(query, users[who].cookie),
					answerOf(okOf(await mcp({ query }))),
					z.object({ data: z.unknown().transform(answerOf) }).parse(await rest({ query })).data,
				]
				for (const name of ['Round_Tax', 'app/tax_rules.server.ts', 'feature/pull_name'])
					for (const answer of await everywhere(name)) expect(answer, `${who} ${name}`).toEqual(found)
				for (const answer of await everywhere('roundxtax')) expect(answer, who).toEqual(none)
				for (const answer of await everywhere('tax -round_tax includedone:true'))
					expect(answer, who).toEqual({ numbers: [written.number], total: 1, acceptedToo: 0 })
			}
			// Typed with its backslash, it is in both
			expect((await board('round\\_tax', users.viewer.cookie)).numbers).toEqual([open.number, written.number])
		}, 60_000)

		it('answer visitors exactly as if the commits said something else', async () => {
			// Near enough that a _ read as any character would find it
			await prisma.story.update({ where: { id: written.id }, data: { title: 'Tax roundxtax' } })
			// More than a search reads to tell a real _ from another character
			await prisma.comment.createMany({
				data: Array.from({ length: 201 }, () => ({
					storyId: open.id,
					content: 'a round_tax round\\_tax',
					githubLogin: 'octocat',
				})),
			})
			const names = ['round_tax', '"round_tax in"', 'app/tax_rules.server.ts', '"[WIP]"', 'R&D', '100%_off']
			const queries = names.flatMap(name => [
				name,
				`${name} includedone:true`,
				`-${name}`,
				`-${name} includedone:true`,
				`tax -(${name} OR nosuchword) includedone:true`,
				`${name} state:accepted`,
			])
			// More of these than a search reads, or holds
			queries.push(
				'round_tax a_b_c __init__.py',
				'-round_tax -a_b_c -b_c',
				'round_tax '.repeat(30).trim(),
				'[WIP] '.repeat(20).trim(),
				// Only a commit has these, so to a visitor nothing matches, and a near title may be offered
				'rename',
				'types',
				'cents roundxtux',
			)
			const stranger = await newStranger()
			const ask = async () => {
				const answers: unknown[] = []
				for (const query of queries) answers.push(await onBoard(query, null))
				for (const query of queries.slice(0, 6)) answers.push(await onBoard(query, stranger.cookie))
				return answers
			}
			const said = await ask()
			for (const name of names) {
				expect(await board(name, null), name).toEqual({ numbers: [], total: 0, acceptedToo: 0 })
				expect(await board(`-${name}`, null), name).toEqual({ numbers: [open.number, written.number], total: 2, acceptedToo: 1 })
			}
			await prisma.comment.updateMany({ where: { story: { projectId }, githubLogin: { not: null } }, data: { content: 'x' } })
			expect(await ask()).toEqual(said)
		}, 120_000)

		it('give a visitor’s API key one answer, whatever it looks for', async () => {
			const { mcp, rest } = await keyFor(await newStranger())
			const refusals = new Set<string>()
			for (const text of ['round_tax', '-round_tax', 'nosuchword', '(round_tax OR nosuchword)', '"round_tax in"']) {
				const ways: Record<string, string>[] = [{ query: text }, { search: text }, { query: 'tax', search: text }]
				for (const args of ways) {
					refusals.add(`mcp ${errorOf(await mcp(args))}`)
					refusals.add(`rest ${JSON.stringify(await rest(args))}`)
				}
			}
			expect([...refusals]).toEqual([
				expect.stringMatching(/^mcp Project .* not found/),
				expect.stringMatching(/^rest .*Project not found.*"status":404/),
			])
		})

		it('are not in `search`, which looks at titles and descriptions only', async () => {
			const { mcp } = await keyFor(users.member)
			expect(answerOf(okOf(await mcp({ search: 'round_tax' }))).numbers).toEqual([])
		})
	})

	it('can’t spell a commit out letter by letter', async () => {
		projectId = await newProject({ isPublic: true })
		secret = await turnOn()
		const story = await addStory()
		await push([`[#${story.number}] Buy Initech`], { repo: { name: 'Secret-Plans', isPrivate: true } })
		const { content } = await prisma.comment.findFirstOrThrow({ where: { storyId: story.id } })
		const pieces = [
			...new Set([1, 2, 3].flatMap(n => Array.from({ length: content.length - n }, (_, i) => content.slice(i, i + n)))),
		]
		const words = pieces.filter(
			piece => /^[\w/.:-]+$/.test(piece) && !/^[-_]+$/.test(piece) && !'tax'.includes(piece.toLowerCase()),
		)
		expect(words.length).toBeGreaterThan(100)
		const visitor = { access: 'public', userId: null } as const
		for (const word of words) {
			for (const query of [`"${word}"`, `"${word}_"`]) {
				expect(await searchStories(prisma, projectId, query, visitor, { limit: 5 }), query).toMatchObject({ ok: true, total: 0 })
			}
		}
	}, 60_000)

	it('see one mention on GitHub however many there were, wherever the story is, while the team sees them all', async () => {
		projectId = await newProject({ isPublic: true })
		secret = await turnOn()
		const say = (storyId: string, content: string) =>
			prisma.comment.create({ data: { storyId, content, authorId: users.owner.id } })
		const [often, never, old] = [await addStory(), await addStory(), await addStory()]
		await say(often.id, 'Before')
		await say(never.id, 'One')
		await say(never.id, 'Two')
		await push([`[#${often.number}] First`])
		const first = await seen(often.id, null)
		await say(often.id, 'Between')
		await push([`[#${often.number}] Second`, `[#${old.number}] Old work`])
		await pull('opened', { title: `[#${often.number}] Third` })
		await push([`[#${old.number}] Older work`])
		// Accepted long ago, so only a link to it loads it
		const acceptedAt = new Date('2025-01-01T00:00:00Z')
		await prisma.story.update({ where: { id: old.id }, data: { state: 'accepted', acceptedAt } })

		const visitor = await seen(often.id, null, `?story=${old.number}`)
		expect(visitor.comments.map(c => c.content)).toEqual(['Before', 'Mentioned on GitHub.', 'Between'])
		// The first one stays the one shown, so its time says nothing about later pushes
		expect(visitor.comments[1]).toEqual(first.comments[1])
		const counts = (who: Awaited<ReturnType<typeof seen>>) =>
			Object.fromEntries([...who.board.currentStories, who.board.linkedStory].map(s => [s?.number, s?.commentCount]))
		expect(counts(visitor)).toEqual({ [often.number]: 3, [never.number]: 2, [old.number]: 1 })

		const viewer = await seen(often.id, 'viewer', `?story=${old.number}`)
		expect(viewer.comments).toHaveLength(5)
		expect(counts(viewer)).toEqual({ [often.number]: 5, [never.number]: 2, [old.number]: 2 })
	})

	it('still see proof links into public repositories, and comments people wrote', async () => {
		projectId = await newProject({ isPublic: true })
		secret = await turnOn()
		const story = await addStory()
		await prisma.comment.create({ data: { storyId: story.id, content: 'Looks good', authorId: users.owner.id } })
		await pull('opened', { title: `[Finishes #${story.number}]` })
		const visitor = await seen(story.id, null)
		expect(visitor.board.currentStories[0].proofUrl).toBe('https://github.com/acme/web/pull/7')
		expect(visitor.comments.map(c => c.content)).toEqual(['Looks good', 'Mentioned on GitHub.'])
	})

	it('can’t read a private proof link off a story that moved here from another project', async () => {
		const story = await addStory()
		await pull('opened', { title: `[Finishes #${story.number}]`, repo: { name: 'secret-plans', isPrivate: true } })
		const from = projectId
		projectId = await newProject({ isPublic: true })
		await moveStory(prisma, story.id, from, projectId, userActor(users.owner))
		const visitor = await seen(story.id, null)
		expect(visitor.board.currentStories).toHaveLength(1)
		expect(JSON.stringify(visitor)).not.toContain('secret-plans')
	})
})
