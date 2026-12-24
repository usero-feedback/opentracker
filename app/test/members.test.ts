import { PrismaD1 } from '@prisma/adapter-d1'
import { PrismaClient } from '@prisma/client'
import type { AppLoadContext } from 'react-router'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { handleLiveSocket } from '~/live/socket.server'
import { addComment } from '~/mcp/tools/addComment'
import { createLabel } from '~/mcp/tools/createLabel'
import { createStory } from '~/mcp/tools/createStory'
import { getStory } from '~/mcp/tools/getStory'
import { listLabels } from '~/mcp/tools/listLabels'
import { listProjects } from '~/mcp/tools/listProjects'
import { listStories } from '~/mcp/tools/listStories'
import { moveStory } from '~/mcp/tools/moveStory'
import { nextStory } from '~/mcp/tools/nextStory'
import { updateProject } from '~/mcp/tools/updateProject'
import { updateStory } from '~/mcp/tools/updateStory'
import type { McpContext, McpToolDefinition } from '~/mcp/types'
import { action as restCreateStory } from '~/routes/api.projects.$projectId.stories'
import { loader as restListProjects } from '~/routes/api.projects'
import { action as boardAction, ACTION_INTENTS, loader as boardLoader } from '~/routes/tracker.$projectId'
import { loader as burnupLoader } from '~/routes/tracker.$projectId_.burnup'
import { loader as commentsLoader } from '~/routes/tracker.$projectId_.comments'
import { loader as exportLoader } from '~/routes/tracker.$projectId_.export[.]csv'
import { action as membersAction, loader as membersLoader } from '~/routes/tracker.$projectId_.members'
import { action as inviteAction, loader as inviteLoader } from '~/routes/_.invite.$token'
import { apiKeyStorageFields } from '~/utils/api-auth.server'
import type { MemberRole } from '~/utils/board-access'
import { jsonToFormData } from '~/utils/deserialise'
import {
	acceptInvite,
	changeRole,
	claimInviteEmail,
	INVITE_EMAIL_LIMITS,
	createInvite,
	findInvite,
	INVITE_TTL_DAYS,
	inviteForRedirect,
	removeMember,
	revokeInvite,
} from '~/utils/members.server'
import { inviteEmail } from '~/utils/invite-email'
import { createImportToken } from '~/utils/pivotal-import/import-token'
import { userActor } from '~/utils/story-events.server'
import { createTrackerDb } from '~/utils/tracker-db.server'
import { importEpics, ImportNotFoundError } from '~/utils/pivotal-import/import.server'
import { applyMigrations, createEmptyDb, createTestDb, MIGRATION_FILES } from './d1'
import { sessionCookie, testContext } from './context'
import { errorOf, mcpContext, okOf, runTool } from './mcp'

// The AWS SDK doesn't load under vitest; email is unconfigured here anyway
vi.mock('@aws-sdk/client-ses', () => ({ SESClient: class {}, SendEmailCommand: class {} }))

const SECRET = 'test-session-secret'
const ROLES = ['owner', 'member', 'viewer'] as const
type Who = MemberRole | 'stranger'
const WHO: readonly Who[] = [...ROLES, 'stranger']

let prisma: PrismaClient
let dispose: () => Promise<void>
let context: AppLoadContext
const revoked: Array<{ projectId: string; userId: string }> = []
const users = {} as Record<Who, { id: string; email: string; cookie: string }>
let projectId = ''

async function newProject(name: string, isPublic = false): Promise<string> {
	const project = await prisma.project.create({ data: { name, userId: users.owner.id, isPublic } })
	await prisma.projectMember.createMany({
		data: ROLES.map(role => ({ projectId: project.id, userId: users[role].id, role })),
	})
	return project.id
}

beforeAll(async () => {
	const db = await createTestDb()
	prisma = db.prisma
	dispose = db.dispose
	const base = testContext(db.db)
	const live = {
		idFromName: (name: string) => name,
		get: (projectId: string) => ({
			fetch: (request: Request) => Promise.resolve(new Response(new URL(request.url).search)),
			changed: () => Promise.resolve(0),
			revokeViewers: () => Promise.resolve(0),
			revokeUser: (userId: string) => {
				revoked.push({ projectId, userId })
				return Promise.resolve(0)
			},
		}),
	}
	// The routes only call idFromName, get, fetch and the revoke methods on the binding
	const env = { ...base.cloudflare.env, BOARD_LIVE: live as unknown as Env['BOARD_LIVE'] }
	const waitUntil = (promise: Promise<unknown>) => void promise
	context = {
		cloudflare: { ...base.cloudflare, env, ctx: { ...base.cloudflare.ctx, waitUntil } },
		liveChanges: new Set<string>(),
		webhookEvents: [],
	}
	for (const who of WHO) {
		const user = await prisma.user.create({ data: { email: `${who}@example.com`, password: 'x' } })
		users[who] = { id: user.id, email: user.email, cookie: await sessionCookie(context, user) }
	}
	projectId = await newProject('Team board')
})

afterAll(async () => {
	await prisma.$disconnect()
	await dispose()
})

function post(url: string, who: Who | null, body: Record<string, unknown>): Request {
	const headers = new Headers()
	if (who) headers.set('Cookie', users[who].cookie)
	return new Request(url, { method: 'POST', headers, body: jsonToFormData(body) })
}

function get(url: string, who: Who | null, extra: Record<string, string> = {}): Request {
	const headers = new Headers(extra)
	if (who) headers.set('Cookie', users[who].cookie)
	return new Request(url, { headers })
}

async function settle<T>(run: () => Promise<T>): Promise<T | Response> {
	try {
		return await run()
	} catch (thrown) {
		if (thrown instanceof Response) return thrown
		throw thrown
	}
}

describe('migration 0016', () => {
	it('makes every existing project’s owner its first member and the author of its stories and comments', async () => {
		const { db, dispose: disposeRaw } = await createEmptyDb()
		const before = MIGRATION_FILES.filter(f => f < '0016')
		await applyMigrations(db, before)
		const now = new Date().toISOString()
		await db.batch([
			db
				.prepare(
					`INSERT INTO "User" (id, email, password, updatedAt) VALUES ('u1', 'a@example.com', 'x', ?), ('u2', 'b@example.com', 'x', ?)`,
				)
				.bind(now, now),
			db
				.prepare(
					`INSERT INTO "Project" (id, name, userId, updatedAt) VALUES ('p1', 'One', 'u1', ?), ('p2', 'Two', 'u2', ?), ('p3', 'Empty', 'u1', ?)`,
				)
				.bind(now, now, now),
			db
				.prepare(
					`INSERT INTO "Story" (id, number, projectId, title, type, updatedAt) VALUES ('s1', 1, 'p1', 'A', 'feature', ?), ('s2', 1, 'p2', 'B', 'bug', ?)`,
				)
				.bind(now, now),
			db
				.prepare(`INSERT INTO "Comment" (id, storyId, content, updatedAt) VALUES ('c1', 's1', 'hi', ?), ('c2', 's2', 'yo', ?)`)
				.bind(now, now),
		])
		await applyMigrations(
			db,
			MIGRATION_FILES.filter(f => f >= '0016'),
		)
		const raw = new PrismaClient({ adapter: new PrismaD1(db) })
		try {
			expect(
				await raw.projectMember.findMany({
					orderBy: { projectId: 'asc' },
					select: { projectId: true, userId: true, role: true },
				}),
			).toEqual([
				{ projectId: 'p1', userId: 'u1', role: 'owner' },
				{ projectId: 'p2', userId: 'u2', role: 'owner' },
				{ projectId: 'p3', userId: 'u1', role: 'owner' },
			])
			expect(await raw.story.findMany({ orderBy: { id: 'asc' }, select: { id: true, requestedById: true } })).toEqual([
				{ id: 's1', requestedById: 'u1' },
				{ id: 's2', requestedById: 'u2' },
			])
			expect(await raw.comment.findMany({ orderBy: { id: 'asc' }, select: { id: true, authorId: true } })).toEqual([
				{ id: 'c1', authorId: 'u1' },
				{ id: 'c2', authorId: 'u2' },
			])
			// Plain ADD COLUMNs: the existing rows and their links survived
			expect(await raw.story.count()).toBe(2)
		} finally {
			await raw.$disconnect()
			await disposeRaw()
		}
	})
})

describe('board action by role', () => {
	// A fresh story and label per call, since some intents delete or move what they touch
	async function payload(intent: string): Promise<Record<string, unknown>> {
		const number = (await prisma.story.count({ where: { projectId } })) + 1000
		const story = await prisma.story.create({
			data: {
				projectId,
				number,
				title: 'Matrix',
				type: 'feature',
				state: 'unstarted',
				iteration: 1,
				description: '- [ ] Ship it',
			},
		})
		const { id: otherId } = await prisma.story.create({
			data: { projectId, number: number + 100_000, title: 'Other', type: 'feature' },
			select: { id: true },
		})
		const label = await prisma.label.create({ data: { projectId, name: `l${number}` } })
		const storyId = story.id
		// A recorded change to revert
		await createTrackerDb(prisma, projectId, { actor: userActor(users.owner) }).updateStory(storyId, { title: 'Matrix 2' })
		const event = await prisma.storyEvent.findFirstOrThrow({ where: { storyId, field: 'title' }, select: { id: true } })
		const epic = await prisma.epic.create({ data: { projectId, labelId: label.id, position: number } })
		const bodies: Record<string, Record<string, unknown>> = {
			createEpic: { type: 'createEpic', name: `e${number}` },
			updateEpic: { type: 'updateEpic', epicId: epic.id, name: `r${number}`, rank: 1 },
			deleteEpic: { type: 'deleteEpic', epicId: epic.id },
			revert: { type: 'revert', eventId: event.id },
			undo: { type: 'undo', storyId, moveId: 'any-move' },
			transition: { type: 'transition', storyId, action: 'start' },
			togglePriority: { type: 'togglePriority', storyId },
			create: { type: 'create', title: 'New', storyType: 'feature' },
			delete: { type: 'delete', storyId },
			update: { type: 'update', storyId, title: 'Edited' },
			toggleTask: { type: 'toggleTask', storyId, line: 0, text: 'Ship it', done: true },
			addLabel: { type: 'addLabel', storyId, labelId: label.id },
			removeLabel: { type: 'removeLabel', storyId, labelId: label.id },
			createLabel: { type: 'createLabel', storyId, name: `n${number}` },
			reorder: { type: 'reorder', storyId, order: 5, column: 'icebox' },
			setVelocity: { type: 'setVelocity', velocity: 3 },
			addComment: { type: 'addComment', storyId, content: 'Hello' },
			close: { type: 'close', storyId, content: 'Not now' },
			reopen: { type: 'reopen', storyId },
			setPublic: { type: 'setPublic', isPublic: false },
			setBlocked: { type: 'setBlocked', storyId, reason: 'Waiting' },
			addBlocker: { type: 'addBlocker', storyId, blocker: otherId },
			removeBlocker: { type: 'removeBlocker', storyId, blockerId: otherId },
			addOwner: { type: 'addOwner', storyId, userId: users.member.id },
			removeOwner: { type: 'removeOwner', storyId, userId: users.member.id },
			setRequester: { type: 'setRequester', storyId, userId: users.viewer.id },
		}
		const body = bodies[intent]
		if (!body) throw new Error(`no payload for ${intent}`)
		return body
	}

	const expected = (who: Who, intent: string): number => {
		if (who === 'stranger') return 404
		if (intent === 'setPublic') return who === 'owner' ? 200 : 403
		return who === 'viewer' ? 403 : 200
	}

	for (const who of WHO) {
		it(`answers a ${who} on every intent by the matrix`, async () => {
			for (const intent of ACTION_INTENTS) {
				const body = await payload(intent)
				const result = await boardAction({
					request: post(`http://localhost/tracker/${projectId}`, who, body),
					params: { projectId },
					context,
				})
				expect(result.init?.status ?? 200, `${who} ${intent}`).toBe(expected(who, intent))
			}
		})
	}
})

describe('board loader and resource routes by role', () => {
	const board = (who: Who | null, id = projectId) =>
		settle(() => boardLoader({ request: get(`http://localhost/tracker/${id}`, who), params: { projectId: id }, context }))

	it('opens the board for every role, read-only for viewers, and hides it from strangers', async () => {
		for (const role of ROLES) {
			const result = await board(role)
			if (result instanceof Response) throw new Error(`${role} got ${result.status}`)
			expect(result.data.access).toBe(role)
			expect(result.data.readOnly).toBe(role === 'viewer')
		}
		const stranger = await board('stranger')
		expect(stranger instanceof Response && stranger.status).toBe(404)
	})

	it('downloads the CSV for owners and members only', async () => {
		for (const who of WHO) {
			const result = await settle(() =>
				exportLoader({ request: get(`http://localhost/tracker/${projectId}/export.csv`, who), params: { projectId }, context }),
			)
			expect(result instanceof Response ? result.status : 0, who).toBe(who === 'owner' || who === 'member' ? 200 : 404)
		}
	})

	it('serves the burnup to every member and nobody else', async () => {
		for (const who of WHO) {
			const result = await burnupLoader({
				request: get(`http://localhost/tracker/${projectId}/burnup`, who),
				params: { projectId },
				context,
			})
			expect(result.status, who).toBe(who === 'stranger' ? 404 : 200)
		}
	})

	it('opens the live socket for every member, tagged with their role and id', async () => {
		for (const who of WHO) {
			const request = get(`http://localhost/tracker/${projectId}/live`, who, { Upgrade: 'websocket' })
			const response = await handleLiveSocket(request, context, projectId)
			if (who === 'stranger') {
				expect(response.status).toBe(404)
				continue
			}
			const params = new URLSearchParams(await response.text())
			expect(params.get('access')).toBe(who)
			expect(params.get('userId')).toBe(users[who].id)
		}
	})

	it('lets owners and members run an import step into the project and refuses viewers and strangers', async () => {
		for (const who of WHO) {
			const userId = users[who].id
			const auth = { secret: SECRET, token: await createImportToken(SECRET, userId, projectId) }
			const run = importEpics(prisma, userId, projectId, [], auth)
			if (who === 'owner' || who === 'member') await expect(run, who).resolves.toEqual({ imported: 0 })
			else await expect(run, who).rejects.toBeInstanceOf(ImportNotFoundError)
		}
	})
})

describe('MCP and REST by role', () => {
	const ctx = {} as Record<Who, McpContext>
	let storyId = ''
	let otherProject = ''

	beforeAll(async () => {
		for (const who of WHO) ctx[who] = await mcpContext(prisma, users[who], `${who}-key`)
		storyId = String(okOf(await runTool(createStory, { projectId, title: 'Via MCP' }, ctx.owner)).id)
		otherProject = await newProject('Second board')
	})

	it('lists every project the key’s user is on, with their role', async () => {
		for (const role of ROLES) {
			const listed = okOf(await runTool(listProjects, {}, ctx[role]))
			const projects = listed.projects as Array<{ id: string; role: string }>
			expect(projects.find(p => p.id === projectId)?.role, role).toBe(role)
		}
		expect(okOf(await runTool(listProjects, {}, ctx.stranger)).totalCount).toBe(0)
	})

	const reads: Array<[McpToolDefinition, () => Record<string, unknown>]> = [
		[listStories, () => ({ projectId })],
		[getStory, () => ({ projectId, storyId })],
		[listLabels, () => ({ projectId })],
		[nextStory, () => ({ projectId, start: false })],
	]
	const writes: Array<[McpToolDefinition, () => Record<string, unknown>]> = [
		[createStory, () => ({ projectId, title: 'Agent story' })],
		[updateStory, () => ({ projectId, storyId, title: 'Agent edit' })],
		[addComment, () => ({ projectId, storyId, content: 'Agent note' })],
		[createLabel, () => ({ projectId, name: 'agent' })],
		[nextStory, () => ({ projectId })],
	]

	it('lets every member read and refuses strangers as not found', async () => {
		for (const [tool, args] of reads) {
			for (const role of ROLES) expect('ok' in (await runTool(tool, args(), ctx[role])), `${role} ${tool.name}`).toBe(true)
			expect(errorOf(await runTool(tool, args(), ctx.stranger))).toContain('not found for this API key')
		}
	})

	it('lets owners and members write and tells a viewer plainly why not', async () => {
		for (const [tool, args] of writes) {
			for (const role of ['owner', 'member'] as const) {
				const result = await runTool(tool, args(), ctx[role])
				expect('error' in result ? result.error : 'ok', `${role} ${tool.name}`).not.toContain('viewer')
			}
			expect(errorOf(await runTool(tool, args(), ctx.viewer)), tool.name).toContain('You are a viewer on this project')
			expect(errorOf(await runTool(tool, args(), ctx.stranger))).toContain('not found for this API key')
		}
	})

	it('moves a story only between projects the key can write to', async () => {
		const id = String(okOf(await runTool(createStory, { projectId, title: 'Mover' }, ctx.owner)).id)
		expect(errorOf(await runTool(moveStory, { projectId, storyId: id, toProjectId: otherProject }, ctx.viewer))).toContain(
			'viewer',
		)
		expect(okOf(await runTool(moveStory, { projectId, storyId: id, toProjectId: otherProject }, ctx.member)).id).toBe(id)
	})

	it('lets only owners rename or reshare a project', async () => {
		expect(okOf(await runTool(updateProject, { projectId, name: 'Team board' }, ctx.owner)).role).toBe('owner')
		expect(errorOf(await runTool(updateProject, { projectId, isPublic: true }, ctx.member))).toContain('Only a project owner')
		expect(errorOf(await runTool(updateProject, { projectId, isPublic: true }, ctx.viewer))).toContain('Only a project owner')
	})

	it('records the key’s user as requester and comment author', async () => {
		const story = okOf(await runTool(createStory, { projectId, title: 'Who filed it' }, ctx.member))
		expect(story.requestedBy).toBe('member')
		const created = await prisma.storyEvent.findFirstOrThrow({ where: { storyId: String(story.id), field: 'created' } })
		expect(created).toMatchObject({ actorUserId: users.member.id, actorKeyId: ctx.member.user.apiKey.id })
		await runTool(addComment, { projectId, storyId: String(story.id), content: 'note' }, ctx.member)
		const full = okOf(await runTool(getStory, { projectId, storyId: String(story.id) }, ctx.viewer))
		expect(full.comments).toEqual([expect.objectContaining({ content: 'note', author: 'member' })])
	})

	it('serves REST to each role: lists with role, creates for owners and members, refuses viewers', async () => {
		const keys = {} as Record<Who, string>
		for (const who of WHO) {
			const key = `lt_rest_${who}`
			await prisma.apiKey.create({ data: { userId: users[who].id, name: `rest-${who}`, ...(await apiKeyStorageFields(key)) } })
			keys[who] = key
		}
		const auth = (who: Who) => ({ Authorization: `Bearer ${keys[who]}`, 'Content-Type': 'application/json' })
		const listed = await restListProjects({
			request: new Request('http://localhost/api/projects', { headers: auth('viewer') }),
			params: {},
			context,
		})
		expect(listed.data).toMatchObject({
			projects: expect.arrayContaining([{ id: projectId, name: 'Team board', role: 'viewer' }]),
		})

		const create = (who: Who) =>
			restCreateStory({
				request: new Request(`http://localhost/api/projects/${projectId}/stories`, {
					method: 'POST',
					headers: auth(who),
					body: JSON.stringify({ title: `REST by ${who}` }),
				}),
				params: { projectId },
				context,
			})
		expect((await create('member')).init?.status).toBe(201)
		expect((await create('viewer')).init?.status).toBe(403)
		expect((await create('stranger')).init?.status).toBe(404)
		const made = await prisma.story.findFirstOrThrow({ where: { title: 'REST by member' }, select: { requestedById: true } })
		expect(made.requestedById).toBe(users.member.id)
	})
})

describe('authorship on the board', () => {
	it('records who filed a story and wrote a comment, shows names to viewers and hides them from the public', async () => {
		const openId = await newProject('Open team board', true)
		const url = `http://localhost/tracker/${openId}`
		await boardAction({
			request: post(url, 'member', { type: 'create', title: 'Filed by member', storyType: 'feature', iterationId: 'current' }),
			params: { projectId: openId },
			context,
		})
		const story = await prisma.story.findFirstOrThrow({ where: { projectId: openId, title: 'Filed by member' } })
		expect(story.requestedById).toBe(users.member.id)
		await boardAction({
			request: post(url, 'owner', { type: 'addComment', storyId: story.id, content: 'Looks good' }),
			params: { projectId: openId },
			context,
		})

		const comments = async (who: Who | null) => {
			const request = get(`${url}/comments?story=${story.id}`, who)
			const result = await commentsLoader({ request, params: { projectId: openId }, context })
			return result.data.comments.map(c => c.author)
		}
		expect(await comments('viewer')).toEqual(['owner'])
		expect(await comments(null)).toEqual([null])

		const requester = async (who: Who | null) => {
			const result = await settle(() => boardLoader({ request: get(url, who), params: { projectId: openId }, context }))
			if (result instanceof Response) throw new Error(`got ${result.status}`)
			return result.data.currentStories.find(s => s.id === story.id)?.requestedBy
		}
		expect(await requester('viewer')).toBe('member')
		expect(await requester(null)).toBeNull()
		expect(await requester('stranger')).toBeNull()
	})
})

describe('invites', () => {
	let inviteProject = ''
	beforeAll(async () => {
		inviteProject = (
			await prisma.project.create({
				data: { name: 'Invites', userId: users.owner.id, members: { create: { userId: users.owner.id, role: 'owner' } } },
			})
		).id
	})

	const invite = (email: string, role: MemberRole = 'member', now?: Date) =>
		createInvite(
			prisma,
			{ projectId: inviteProject, email, role, invitedBy: { id: users.owner.id, sessionVersion: 0 }, secret: SECRET },
			now,
		)
	const newUser = (email: string) => prisma.user.create({ data: { email, password: 'x' }, select: { id: true, email: true } })
	const tokenOf = async (result: Awaited<ReturnType<typeof invite>>) => {
		if (!result.ok) throw new Error(result.error)
		return result.token
	}

	it('joins a signed-in invitee whose email matches in any case, with the invited role, once', async () => {
		const token = await tokenOf(await invite('  Pip@Example.com ', 'viewer'))
		const pip = await newUser('pip@EXAMPLE.com')
		expect(await acceptInvite(prisma, token, pip)).toMatchObject({ status: 'joined', projectId: inviteProject })
		const member = await prisma.projectMember.findUniqueOrThrow({
			where: { projectId_userId: { projectId: inviteProject, userId: pip.id } },
		})
		expect(member.role).toBe('viewer')
		expect(await acceptInvite(prisma, token, pip)).toEqual({ status: 'alreadyMember', projectId: inviteProject })
		const other = await newUser('someone-else@example.com')
		expect((await acceptInvite(prisma, token, other)).status).toBe('used')
	})

	it('refuses an expired invite', async () => {
		const sent = new Date(Date.now() - (INVITE_TTL_DAYS + 1) * 24 * 60 * 60 * 1000)
		const token = await tokenOf(await invite('late@example.com', 'member', sent))
		const late = await newUser('late@example.com')
		expect((await acceptInvite(prisma, token, late)).status).toBe('expired')
		expect(await inviteForRedirect(prisma, `/invite/${token}`)).toBeNull()
	})

	it('treats a revoked invite as gone', async () => {
		const result = await invite('gone@example.com')
		const token = await tokenOf(result)
		if (!result.ok) throw new Error('unreachable')
		expect(await revokeInvite(prisma, inviteProject, result.invite.id)).toBe(true)
		const gone = await newUser('gone@example.com')
		expect(await acceptInvite(prisma, token, gone)).toEqual({ status: 'notFound' })
		expect(await findInvite(prisma, token)).toBeNull()
	})

	it('shows the wrong account a plain refusal and leaves the invite open', async () => {
		const token = await tokenOf(await invite('right@example.com'))
		const wrong = await newUser('wrong@example.com')
		expect((await acceptInvite(prisma, token, wrong)).status).toBe('wrongEmail')
		const right = await newUser('right@example.com')
		expect((await acceptInvite(prisma, token, right)).status).toBe('joined')
	})

	it('keeps one invite per address: inviting again keeps the link and takes the new role and expiry', async () => {
		const sent = new Date(Date.now() - (INVITE_TTL_DAYS + 1) * 24 * 60 * 60 * 1000)
		const first = await tokenOf(await invite('twice@example.com', 'viewer', sent))
		const second = await tokenOf(await invite('twice@example.com', 'member'))
		expect(second).toBe(first)
		const now = await findInvite(prisma, first)
		expect(now).toMatchObject({ role: 'member', email: 'twice@example.com', inviterName: 'owner' })
		expect(now && now.expiresAt > new Date()).toBe(true)
		expect(await prisma.projectInvite.count({ where: { projectId: inviteProject, email: 'twice@example.com' } })).toBe(1)
	})

	it('answers two quick invites to one address with the same invite, not an error', async () => {
		const [a, b] = await Promise.all([invite('quick@example.com'), invite('quick@example.com')])
		expect(await tokenOf(a)).toBe(await tokenOf(b))
		expect(await prisma.projectInvite.count({ where: { projectId: inviteProject, email: 'quick@example.com' } })).toBe(1)
	})

	it('gives someone who joined and left a fresh link when invited again', async () => {
		const first = await tokenOf(await invite('back@example.com'))
		const back = await newUser('back@example.com')
		expect((await acceptInvite(prisma, first, back)).status).toBe('joined')
		await removeMember(prisma, inviteProject, back.id, userActor(back))
		const second = await tokenOf(await invite('back@example.com'))
		expect(second).not.toBe(first)
		expect((await acceptInvite(prisma, second, back)).status).toBe('joined')
	})

	it('refuses to invite someone already on the project', async () => {
		expect(await invite('OWNER@example.com')).toEqual({ ok: false, error: 'owner@example.com is already on this project.' })
	})

	it('names the inviter and project on login and signup only for an open invite path', async () => {
		const token = await tokenOf(await invite('context@example.com'))
		expect(await inviteForRedirect(prisma, `/invite/${token}`)).toEqual({
			inviterName: 'owner',
			projectName: 'Invites',
			email: 'context@example.com',
		})
		expect(await inviteForRedirect(prisma, `/tracker/${inviteProject}`)).toBeNull()
		expect(await inviteForRedirect(prisma, null)).toBeNull()
	})

	it('sends a signed-out invitee to sign up or log in with the email filled, and a signed-in one to the board', async () => {
		const token = await tokenOf(await invite('fresh@example.com'))
		const signedOut = await settle(() =>
			inviteLoader({ request: get(`http://localhost/invite/${token}`, null), params: { token }, context }),
		)
		if (!(signedOut instanceof Response)) throw new Error('expected a redirect')
		expect(signedOut.headers.get('Location')).toBe(`/signup?redirectTo=%2Finvite%2F${token}`)

		// Any case in the invite finds the lowercase account
		const existing = await tokenOf(await invite('Stranger@Example.com'))
		const toLogin = await settle(() =>
			inviteLoader({ request: get(`http://localhost/invite/${existing}`, null), params: { token: existing }, context }),
		)
		expect(toLogin instanceof Response && toLogin.headers.get('Location')).toMatch(/^\/login\?redirectTo=/)

		// Opening the link only shows the invite; the POST joins
		const page = { request: get(`http://localhost/invite/${existing}`, 'stranger'), params: { token: existing }, context }
		expect(await inviteLoader(page)).toEqual({ status: 'open', inviterName: 'owner', projectName: 'Invites', role: 'member' })
		expect(await prisma.projectMember.count({ where: { projectId: inviteProject, userId: users.stranger.id } })).toBe(0)
		const joined = await settle(() =>
			inviteAction({
				request: post(`http://localhost/invite/${existing}`, 'stranger', {}),
				params: { token: existing },
				context,
			}),
		)
		expect(joined instanceof Response && joined.headers.get('Location')).toBe(`/tracker/${inviteProject}`)
		const again = await settle(() => inviteLoader(page))
		expect(again instanceof Response && again.headers.get('Location')).toBe(`/tracker/${inviteProject}`)
		await removeMember(prisma, inviteProject, users.stranger.id, userActor(users.stranger))

		const signedOutPost = await settle(() =>
			inviteAction({ request: post(`http://localhost/invite/${token}`, null, {}), params: { token }, context }),
		)
		expect(signedOutPost instanceof Response && signedOutPost.headers.get('Location')).toContain('/login?redirectTo=')

		const missing = await inviteLoader({
			request: get('http://localhost/invite/nope', 'member'),
			params: { token: 'nope' },
			context,
		})
		expect(missing).toEqual({ status: 'notFound', signedIn: true })
	})
})

describe('last owner', () => {
	let soloProject = ''
	beforeAll(async () => {
		soloProject = (
			await prisma.project.create({
				data: {
					name: 'Solo',
					userId: users.owner.id,
					members: {
						create: [
							{ userId: users.owner.id, role: 'owner' },
							{ userId: users.member.id, role: 'member' },
						],
					},
				},
			})
		).id
	})

	it('cannot be demoted or removed, and can once there is another owner', async () => {
		const refusal = { ok: false, error: 'A project needs at least one owner. Make someone else an owner first.' }
		const actor = userActor(users.owner)
		expect(await changeRole(prisma, soloProject, users.owner.id, 'member', actor)).toEqual(refusal)
		expect(await removeMember(prisma, soloProject, users.owner.id, actor)).toEqual(refusal)
		expect(await changeRole(prisma, soloProject, users.member.id, 'owner', actor)).toEqual({ ok: true })
		expect(await changeRole(prisma, soloProject, users.owner.id, 'viewer', actor)).toEqual({ ok: true })
		expect(await removeMember(prisma, soloProject, users.member.id, actor)).toEqual(refusal)
	})

	it('keeps an owner when two owners demote or remove each other at the same moment', async () => {
		const pair = async (name: string) =>
			(
				await prisma.project.create({
					data: {
						name,
						userId: users.owner.id,
						members: {
							create: [
								{ userId: users.owner.id, role: 'owner' },
								{ userId: users.member.id, role: 'owner' },
							],
						},
					},
				})
			).id
		const owners = (id: string) => prisma.projectMember.count({ where: { projectId: id, role: 'owner' } })

		const demoted = await pair('Race demote')
		const demotions = await Promise.all([
			changeRole(prisma, demoted, users.owner.id, 'member', userActor(users.member)),
			changeRole(prisma, demoted, users.member.id, 'member', userActor(users.owner)),
		])
		expect(demotions.filter(r => r.ok)).toHaveLength(1)
		expect(await owners(demoted)).toBe(1)

		const removed = await pair('Race remove')
		const removals = await Promise.all([
			removeMember(prisma, removed, users.owner.id, userActor(users.member)),
			removeMember(prisma, removed, users.member.id, userActor(users.owner)),
		])
		expect(removals.filter(r => r.ok)).toHaveLength(1)
		expect(await owners(removed)).toBe(1)
	})
})

describe('invite email limits', () => {
	const sender = async (minutesOld: number) =>
		(
			await prisma.user.create({
				data: {
					email: `sender-${crypto.randomUUID()}@example.com`,
					password: 'x',
					createdAt: new Date(Date.now() - minutesOld * 60_000),
				},
			})
		).id
	const at = (minutesFromNow: number) => new Date(Date.now() + minutesFromNow * 60_000)

	it('sends nothing from an account under 10 minutes old', async () => {
		expect(await claimInviteEmail(prisma, await sender(5), 'a@example.com')).toBe('newAccount')
		expect(await claimInviteEmail(prisma, await sender(11), 'a@example.com')).toBe('send')
	})

	it('skips an address emailed under a minute ago, by anyone, in any case', async () => {
		const [one, two] = await Promise.all([sender(60), sender(60)])
		expect(await claimInviteEmail(prisma, one, 'Same@Example.com')).toBe('send')
		expect(await claimInviteEmail(prisma, two, 'same@example.com')).toBe('recent')
		expect(await claimInviteEmail(prisma, two, 'same@example.com', at(2))).toBe('send')
	})

	it('allows 10 emails per 10 minutes and 50 a day per sender, the first of a burst going out', async () => {
		const id = await sender(60 * 48)
		const burst = await Promise.all(Array.from({ length: 12 }, (_, i) => claimInviteEmail(prisma, id, `burst${i}@example.com`)))
		expect(burst.filter(v => v === 'send')).toHaveLength(INVITE_EMAIL_LIMITS.perTenMinutes)
		expect(burst.filter(v => v === 'limited')).toHaveLength(2)
		let sent = 10
		for (let window = 1; window <= 5; window++) {
			for (let i = 0; i < 10; i++) {
				const verdict = await claimInviteEmail(prisma, id, `day${window}-${i}@example.com`, at(window * 11))
				if (verdict === 'send') sent++
			}
		}
		expect(sent).toBe(INVITE_EMAIL_LIMITS.perDay)
		expect(await prisma.inviteEmail.count({ where: { userId: id } })).toBe(INVITE_EMAIL_LIMITS.perDay)
	})

	it('uses a fixed subject and keeps the project name out of it and the preview', () => {
		const message = inviteEmail({
			inviterName: 'mallory',
			projectName: 'Your account is locked',
			role: 'member',
			url: 'https://x/invite/t',
		})
		expect(message.subject).toBe("You're invited to a project on opentracker")
		expect(message.previewText).not.toContain('locked')
		expect(message.html).toContain('Your account is locked')
	})
})

describe('members page', () => {
	const url = () => `http://localhost/tracker/${projectId}/members`
	const act = (who: Who, body: Record<string, unknown>) =>
		settle(() => membersAction({ request: post(url(), who, body), params: { projectId }, context }))

	it('lists members to every member, invites only to owners, and 404s strangers', async () => {
		for (const role of ROLES) {
			const page = await settle(() => membersLoader({ request: get(url(), role), params: { projectId }, context }))
			if (page instanceof Response) throw new Error(`${role} got ${page.status}`)
			expect(page.members.map(m => m.role).sort()).toEqual(['member', 'owner', 'viewer'])
			expect(page.role).toBe(role)
			if (role !== 'owner') expect(page.invites).toEqual([])
		}
		const stranger = await settle(() => membersLoader({ request: get(url(), 'stranger'), params: { projectId }, context }))
		expect(stranger instanceof Response && stranger.status).toBe(404)
	})

	it('lets an owner invite and get a link, without email when none is set up, and refuses anyone else', async () => {
		const log = vi.spyOn(console, 'log').mockImplementation(() => {})
		const result = await act('owner', { type: 'invite', email: 'new@example.com', role: 'viewer' })
		log.mockRestore()
		if (result instanceof Response) throw new Error('unexpected response')
		expect(result.data).toMatchObject({ type: 'invited', email: 'new@example.com', sent: 'off' })
		expect(result.data.type === 'invited' && result.data.link).toMatch(/^http:\/\/localhost\/invite\/[A-Za-z0-9_-]{40,}$/)
		for (const who of ['member', 'viewer'] as const) {
			const refused = await act(who, { type: 'invite', email: 'x@example.com', role: 'member' })
			expect(refused instanceof Response ? 0 : refused.init?.status, who).toBe(403)
		}
	})

	it('with email set up, still gives a new account the link but sends nothing', async () => {
		const env = {
			...context.cloudflare.env,
			ENVIRONMENT: 'prod',
			SES_AWS_ACCESS_KEY_ID: 'k',
			SES_AWS_SECRET_ACCESS_KEY: 's',
			EMAIL_FROM: 'a@b.c',
		}
		const prod = { ...context, cloudflare: { ...context.cloudflare, env } }
		const sent = vi.spyOn(console, 'log').mockImplementation(() => {})
		const result = await membersAction({
			request: post(url(), 'owner', { type: 'invite', email: 'brand-new@example.com', role: 'member' }),
			params: { projectId },
			context: prod,
		})
		sent.mockRestore()
		expect(result instanceof Response ? null : result.data).toMatchObject({ type: 'invited', sent: 'newAccount' })
		expect(await prisma.inviteEmail.count({ where: { email: 'brand-new@example.com' } })).toBe(0)
	})

	it('closes the removed member’s live board when an owner removes them', async () => {
		const extra = await prisma.user.create({ data: { email: 'temp@example.com', password: 'x' } })
		await prisma.projectMember.create({ data: { projectId, userId: extra.id, role: 'member' } })
		revoked.length = 0
		const result = await act('owner', { type: 'remove', userId: extra.id })
		expect(result instanceof Response ? 0 : result.data).toEqual({ type: 'done' })
		await vi.waitFor(() => expect(revoked).toEqual([{ projectId, userId: extra.id }]))
		expect(await prisma.projectMember.count({ where: { projectId, userId: extra.id } })).toBe(0)
	})
})
