import type { PrismaClient } from '@prisma/client'
import type { AppLoadContext } from 'react-router'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { z } from 'zod'
import { notifyWritesThrough, type LiveChanges } from '~/live/notify.server'
import { createStory } from '~/mcp/tools/createStory'
import { getStory } from '~/mcp/tools/getStory'
import { listStories } from '~/mcp/tools/listStories'
import { moveStory } from '~/mcp/tools/moveStory'
import { nextStory } from '~/mcp/tools/nextStory'
import { updateStory } from '~/mcp/tools/updateStory'
import type { McpContext } from '~/mcp/types'
import { action as boardAction, loader as boardLoader } from '~/routes/tracker.$projectId'
import { jsonToFormData } from '~/utils/deserialise'
import { ownerMembership } from '~/utils/members.server'
import { addOwner, replaceOwners } from '~/utils/owners.server'
import { loadExportStories } from '~/utils/pivotal-import/export.server'
import { createTestDb } from './d1'
import { sessionCookie, testContext } from './context'
import { errorOf, mcpContext, okOf, runTool } from './mcp'

const ROLES = ['owner', 'member', 'viewer'] as const
type Role = (typeof ROLES)[number]

let prisma: PrismaClient
let dispose: () => Promise<void>
let context: AppLoadContext
let projectId = ''
const users = {} as Record<Role | 'stranger', { id: string; email: string; cookie: string }>
const agents = {} as Record<Role, McpContext>

const Story = z.object({ id: z.string(), owners: z.array(z.string()), requestedBy: z.string().nullable() })

beforeAll(async () => {
	const db = await createTestDb()
	prisma = db.prisma
	dispose = db.dispose
	context = testContext(db.db)
	for (const who of [...ROLES, 'stranger'] as const) {
		const user = await prisma.user.create({ data: { email: `${who}.person@example.com`, password: 'x' } })
		users[who] = { id: user.id, email: user.email, cookie: await sessionCookie(context, user) }
	}
	const project = await prisma.project.create({ data: { name: 'Owners', userId: users.owner.id, isPublic: true } })
	projectId = project.id
	await prisma.projectMember.createMany({ data: ROLES.map(role => ({ projectId, userId: users[role].id, role })) })
	for (const role of ROLES) agents[role] = await mcpContext(prisma, users[role], `${role}-laptop`)
})

afterAll(async () => {
	await prisma.$disconnect()
	await dispose()
})

function board(who: Role | 'stranger' | null, body?: Record<string, unknown>): Request {
	const headers = new Headers()
	if (who) headers.set('Cookie', users[who].cookie)
	const url = `http://localhost/tracker/${projectId}`
	return body ? new Request(url, { method: 'POST', headers, body: jsonToFormData(body) }) : new Request(url, { headers })
}

const act = (who: Role | 'stranger' | null, body: Record<string, unknown>) =>
	boardAction({ request: board(who, body), params: { projectId }, context })

async function newStory(title: string, state = 'unstarted'): Promise<string> {
	return Story.parse(okOf(await runTool(createStory, { projectId, title, state }, agents.owner))).id
}

const ownerIds = async (storyId: string) =>
	(await prisma.storyOwner.findMany({ where: { storyId }, orderBy: { createdAt: 'asc' }, select: { userId: true } })).map(
		o => o.userId,
	)

describe('starting a story nobody owns', () => {
	it('makes the person who pressed Start its owner, and history says so', async () => {
		const storyId = await newStory('Board start')
		expect((await act('member', { type: 'transition', storyId, action: 'start' })).init?.status ?? 200).toBe(200)
		expect(await ownerIds(storyId)).toEqual([users.member.id])
		const event = await prisma.storyEvent.findFirst({ where: { storyId, field: 'owner' } })
		expect(event).toMatchObject({ oldValue: null, newValue: users.member.email, actorUserId: users.member.id })
	})

	it('keeps the owners a story already has', async () => {
		const storyId = await newStory('Already owned')
		await act('owner', { type: 'addOwner', storyId, userId: users.owner.id })
		await act('member', { type: 'transition', storyId, action: 'start' })
		expect(await ownerIds(storyId)).toEqual([users.owner.id])
	})

	it('does the same through update_story and next_story, as the key’s user', async () => {
		const viaUpdate = await newStory('MCP start')
		await runTool(updateStory, { projectId, storyId: viaUpdate, state: 'started' }, agents.member)
		expect(await ownerIds(viaUpdate)).toEqual([users.member.id])

		await prisma.story.updateMany({ where: { projectId, state: { in: ['unstarted', 'rejected'] } }, data: { state: 'finished' } })
		const queued = await newStory('Next up')
		const picked = z.object({ story: z.object({ id: z.string(), owners: z.array(z.string()) }) })
		const next = picked.parse(okOf(await runTool(nextStory, { projectId }, agents.member)))
		expect(next.story.id).toBe(queued)
		expect(next.story.owners).toEqual([users.member.email])
	})

	it('starts a story for someone else when owners come in the same call', async () => {
		const storyId = await newStory('Pair')
		const updated = Story.parse(
			okOf(
				await runTool(updateStory, { projectId, storyId, state: 'started', owners: [users.owner.email, 'me'] }, agents.member),
			),
		)
		expect(updated.owners).toEqual([users.owner.email, users.member.email])
	})
})

describe('who can set owners', () => {
	it('refuses viewers and the public on the board', async () => {
		const storyId = await newStory('Locked')
		for (const type of ['addOwner', 'removeOwner']) {
			expect((await act('viewer', { type, storyId, userId: users.member.id })).init?.status).toBe(403)
			expect((await act(null, { type, storyId, userId: users.member.id })).init?.status).toBe(403)
		}
		expect((await act('stranger', { type: 'setRequester', storyId, userId: users.member.id })).init?.status).toBe(403)
		expect(await ownerIds(storyId)).toEqual([])
	})

	it('only lets owners and members own a story; anyone on the project can request one', async () => {
		const storyId = await newStory('Who')
		const viewerOwner = await act('member', { type: 'addOwner', storyId, userId: users.viewer.id })
		expect(viewerOwner.init?.status).toBe(400)
		const outsider = await act('member', { type: 'addOwner', storyId, userId: users.stranger.id })
		expect(outsider.init?.status).toBe(400)
		expect(await ownerIds(storyId)).toEqual([])
		expect((await act('member', { type: 'setRequester', storyId, userId: users.viewer.id })).init?.status ?? 200).toBe(200)
		expect((await prisma.story.findUniqueOrThrow({ where: { id: storyId } })).requestedById).toBe(users.viewer.id)
		const event = await prisma.storyEvent.findFirst({ where: { storyId, field: 'requester' } })
		expect(event).toMatchObject({ oldValue: users.owner.email, newValue: users.viewer.email })
	})

	it('refuses a viewer’s key and names the people who can own stories', async () => {
		const storyId = await newStory('Agent owners')
		expect(errorOf(await runTool(updateStory, { projectId, storyId, owners: ['me'] }, agents.viewer))).toContain('viewer')
		const error = errorOf(await runTool(updateStory, { projectId, storyId, owners: [users.viewer.email] }, agents.member))
		const [refused, allowed] = error.split('one of:')
		expect(refused).toContain(users.viewer.email)
		expect(allowed).toContain(users.member.email)
		expect(allowed).not.toContain(users.viewer.email)
		expect(await ownerIds(storyId)).toEqual([])
	})

	it('replaces the set, records each change, and clears with []', async () => {
		const storyId = await newStory('Swap')
		await runTool(updateStory, { projectId, storyId, owners: ['me', users.member.email] }, agents.owner)
		await runTool(updateStory, { projectId, storyId, owners: [users.member.email.toUpperCase()] }, agents.owner)
		expect(await ownerIds(storyId)).toEqual([users.member.id])
		const changes = await prisma.storyEvent.findMany({
			where: { storyId, field: 'owner' },
			orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
			select: { oldValue: true, newValue: true },
		})
		expect(changes).toEqual([
			{ oldValue: null, newValue: users.owner.email },
			{ oldValue: null, newValue: users.member.email },
			{ oldValue: users.owner.email, newValue: null },
		])
		const cleared = Story.parse(okOf(await runTool(updateStory, { projectId, storyId, owners: [] }, agents.owner)))
		expect(cleared.owners).toEqual([])
	})

	it('keeps an owner who became a viewer while others change, but won’t add them back', async () => {
		const storyId = await newStory('Left the team')
		await act('owner', { type: 'addOwner', storyId, userId: users.member.id })
		const role = (to: Role) =>
			prisma.projectMember.update({
				where: { projectId_userId: { projectId, userId: users.member.id } },
				data: { role: to },
			})
		await role('viewer')
		try {
			const both = await act('owner', { type: 'addOwner', storyId, userId: users.owner.id })
			expect(both.init?.status ?? 200).toBe(200)
			expect(await ownerIds(storyId)).toEqual([users.member.id, users.owner.id])
			await act('owner', { type: 'removeOwner', storyId, userId: users.member.id })
			const back = await act('owner', { type: 'addOwner', storyId, userId: users.member.id })
			expect(back.init?.status).toBe(400)
			expect(await ownerIds(storyId)).toEqual([users.owner.id])
		} finally {
			await role('member')
		}
	})

	it('creates a story with owners and a requester', async () => {
		const created = Story.parse(
			okOf(
				await runTool(
					createStory,
					{ projectId, title: 'Filed for them', owners: [users.member.email], requester: users.viewer.email },
					agents.owner,
				),
			),
		)
		expect(created.owners).toEqual([users.member.email])
		expect(created.requestedBy).toBe('viewer.person')
		const got = Story.parse(okOf(await runTool(getStory, { projectId, storyId: created.id }, agents.viewer)))
		expect(got.owners).toEqual([users.member.email])
	})
})

describe('board changes that land together', () => {
	const extra: string[] = []
	const statusOf = (result: Awaited<ReturnType<typeof act>>) => result.init?.status ?? 200
	const ownerEvents = async (storyId: string) =>
		(await prisma.storyEvent.findMany({ where: { storyId, field: 'owner' }, select: { oldValue: true, newValue: true } })).map(
			e => (e.newValue === null ? `-${e.oldValue}` : `+${e.newValue}`),
		)

	beforeAll(async () => {
		for (let i = 0; i < 6; i++) {
			const user = await prisma.user.create({ data: { email: `extra.${i}@example.com`, password: 'x' } })
			await prisma.projectMember.create({ data: { projectId, userId: user.id, role: 'member' } })
			extra.push(user.id)
		}
	})
	afterAll(() => prisma.projectMember.deleteMany({ where: { projectId, userId: { in: extra } } }))

	it('keeps an add and a remove of different people, with one history entry each and a live ping', async () => {
		const storyId = await newStory('Handover')
		await act('owner', { type: 'addOwner', storyId, userId: users.owner.id })
		context.liveChanges.clear()
		const results = await Promise.all([
			act('owner', { type: 'addOwner', storyId, userId: users.member.id }),
			act('member', { type: 'removeOwner', storyId, userId: users.owner.id }),
		])
		expect(results.map(statusOf)).toEqual([200, 200])
		expect(await ownerIds(storyId)).toEqual([users.member.id])
		expect((await ownerEvents(storyId)).sort()).toEqual(
			[`+${users.owner.email}`, `+${users.member.email}`, `-${users.owner.email}`].sort(),
		)
		expect(context.liveChanges).toEqual(new Map([[projectId, new Set([storyId])]]))
	})

	it('saves and records a double click once', async () => {
		const storyId = await newStory('Double')
		const twice = (type: string) =>
			Promise.all([1, 2].map(() => act('owner', { type, storyId, userId: users.member.id }))).then(all => all.map(statusOf))
		expect(await twice('addOwner')).toEqual([200, 200])
		expect(await ownerIds(storyId)).toEqual([users.member.id])
		expect(await twice('removeOwner')).toEqual([200, 200])
		expect(await ownerIds(storyId)).toEqual([])
		expect((await ownerEvents(storyId)).sort()).toEqual([`+${users.member.email}`, `-${users.member.email}`].sort())
	})

	it('never goes past five, and never says yes to an owner it did not keep', async () => {
		const storyId = await newStory('Crowd')
		const results = await Promise.all(extra.map(userId => act('owner', { type: 'addOwner', storyId, userId })))
		const saved = extra.filter((_, i) => statusOf(results[i]) === 200)
		expect(results.map(statusOf).every(s => s === 200 || s === 400)).toBe(true)
		expect((await ownerIds(storyId)).sort()).toEqual([...saved].sort())
		expect(saved).toHaveLength(5)
		expect(await ownerEvents(storyId)).toHaveLength(saved.length)
	})

	// A client whose first owner write lands just after these rivals', with the projects it pinged
	function racing(storyId: string, rivals: string[]) {
		let raced = false
		const storyOwner = new Proxy(prisma.storyOwner, {
			get(target, key) {
				const method: unknown = Reflect.get(target, key)
				if ((key !== 'create' && key !== 'upsert') || typeof method !== 'function') return method
				return async (args: unknown): Promise<unknown> => {
					if (!raced) {
						raced = true
						await prisma.storyOwner.createMany({ data: rivals.map(userId => ({ storyId, userId, createdAt: new Date(0) })) })
					}
					return method.call(target, args)
				}
			},
		})
		const client = new Proxy(prisma, { get: (target, key) => (key === 'storyOwner' ? storyOwner : Reflect.get(target, key)) })
		const pinged: LiveChanges = new Map()
		notifyWritesThrough(client, pinged)
		return { client, pinged }
	}

	it('pings the board when the loser of the last slot backs out', async () => {
		const storyId = await newStory('Last slot')
		const { client, pinged } = racing(storyId, extra.slice(0, 5))
		expect(await addOwner(client, projectId, storyId, extra[5])).toMatchObject({ ok: false })
		expect((await ownerIds(storyId)).sort()).toEqual(extra.slice(0, 5).sort())
		expect(pinged).toEqual(new Map([[projectId, new Set([storyId])]]))
	})

	it('keeps a full-list change within five when others land first, and reports only who stayed', async () => {
		const storyId = await newStory('Full list')
		const { client, pinged } = racing(storyId, extra.slice(0, 3))
		const wanted = extra.slice(3).map((userId, i) => ({ userId, email: `extra.${i + 3}@example.com` }))
		expect(await replaceOwners(client, projectId, storyId, wanted)).toEqual([
			{ field: 'owner', oldValue: null, newValue: 'extra.3@example.com' },
			{ field: 'owner', oldValue: null, newValue: 'extra.4@example.com' },
		])
		expect((await ownerIds(storyId)).sort()).toEqual(extra.slice(0, 5).sort())
		expect(pinged).toEqual(new Map([[projectId, new Set([storyId])]]))
	})

	it('refuses a sixth owner, and accepts one again after a remove', async () => {
		const storyId = await newStory('Full')
		for (const userId of extra.slice(0, 5)) expect(statusOf(await act('owner', { type: 'addOwner', storyId, userId }))).toBe(200)
		const sixth = await act('owner', { type: 'addOwner', storyId, userId: extra[5] })
		expect(sixth).toMatchObject({ data: { error: 'A story can have at most 5 owners.' }, init: { status: 400 } })
		await act('owner', { type: 'removeOwner', storyId, userId: extra[0] })
		expect(statusOf(await act('owner', { type: 'addOwner', storyId, userId: extra[5] }))).toBe(200)
		expect(await ownerIds(storyId)).toEqual(extra.slice(1))
	})

	it('404s a story from another project', async () => {
		const other = await prisma.project.create({ data: { name: 'Other', userId: users.owner.id } })
		const { id: storyId } = await prisma.story.create({
			data: { projectId: other.id, number: 1, title: 'Not here', type: 'chore', owners: { create: { userId: users.owner.id } } },
		})
		expect(statusOf(await act('owner', { type: 'addOwner', storyId, userId: users.member.id }))).toBe(404)
		expect(statusOf(await act('owner', { type: 'removeOwner', storyId, userId: users.owner.id }))).toBe(404)
		expect(await ownerIds(storyId)).toEqual([users.owner.id])
	})

	it('adds the same label twice without an error', async () => {
		const storyId = await newStory('Labelled')
		const label = await prisma.label.create({ data: { projectId, name: 'twice' } })
		const results = await Promise.all([1, 2].map(() => act('owner', { type: 'addLabel', storyId, labelId: label.id })))
		expect(results.map(statusOf)).toEqual([200, 200])
		expect(await prisma.storyEvent.count({ where: { storyId, field: 'label' } })).toBe(1)
	})
})

describe('list_stories owner filter', () => {
	it('lists my stories with "me" and someone else’s by email', async () => {
		const mine = await newStory('Mine to filter')
		await runTool(updateStory, { projectId, storyId: mine, owners: ['me'] }, agents.owner)
		const Listed = z.object({ stories: z.array(z.object({ id: z.string(), owners: z.array(z.string()) })) })
		const listed = Listed.parse(okOf(await runTool(listStories, { projectId, owner: 'me', limit: 200 }, agents.owner)))
		expect(listed.stories.map(s => s.id)).toContain(mine)
		expect(listed.stories.every(s => s.owners.includes(users.owner.email))).toBe(true)
		const byEmail = Listed.parse(
			okOf(await runTool(listStories, { projectId, owner: users.owner.email, limit: 200 }, agents.member)),
		)
		expect(byEmail.stories.map(s => s.id)).toEqual(listed.stories.map(s => s.id))
		expect(errorOf(await runTool(listStories, { projectId, owner: 'nobody@example.com' }, agents.owner))).toContain(
			'not on this project',
		)
	})
})

describe('what each visitor sees', () => {
	it('gives the team names and the people to pick, and the public only initials', async () => {
		const storyId = await newStory('Seen')
		await runTool(updateStory, { projectId, storyId, owners: [users.member.email] }, agents.owner)
		const Loaded = z.object({
			currentStories: z.array(
				z.object({
					id: z.string(),
					requestedBy: z.string().nullable(),
					owners: z.array(
						z.object({
							userId: z.string().nullable(),
							email: z.string().nullable(),
							name: z.string().nullable(),
							initials: z.string(),
						}),
					),
				}),
			),
			people: z.array(z.object({ email: z.string() })),
			me: z.object({ userId: z.string().nullable() }).nullable(),
		})
		const load = async (who: Role | null) =>
			Loaded.parse((await boardLoader({ request: board(who), params: { projectId }, context })).data)

		const member = await load('member')
		expect(member.currentStories.find(s => s.id === storyId)?.owners).toEqual([
			{ userId: users.member.id, email: users.member.email, name: 'member.person', initials: 'MP' },
		])
		expect(member.people.map(p => p.email).sort()).toEqual([users.member.email, users.owner.email, users.viewer.email].sort())
		expect(member.me?.userId).toBe(users.member.id)

		expect((await load('viewer')).people).toEqual([])

		const outsider = await load(null)
		expect(outsider.me).toBeNull()
		expect(outsider.people).toEqual([])
		expect(outsider.currentStories.find(s => s.id === storyId)?.owners).toEqual([
			{ userId: null, email: null, name: null, initials: 'MP' },
		])
		expect(JSON.stringify(outsider)).not.toContain('person@example.com')
	})
})

describe('a board with hundreds of owned stories', () => {
	// Past ~98 stories Prisma splits the owners query and merges the parts itself
	it('loads on the board, in list_stories and in the CSV export, owners in the order they were added', async () => {
		const big = await prisma.project.create({
			data: { name: 'Big', userId: users.owner.id, members: ownerMembership(users.owner.id) },
			select: { id: true },
		})
		await prisma.projectMember.create({ data: { projectId: big.id, userId: users.member.id, role: 'member' } })
		const ids = Array.from({ length: 250 }, (_, i) => `big-${i}`)
		await prisma.story.createMany({
			data: ids.map((id, i) => ({
				id,
				number: i + 1,
				projectId: big.id,
				title: id,
				type: 'feature',
				state: 'unstarted',
				position: i,
				requestedById: users.owner.id,
			})),
		})
		const at = Date.now()
		await prisma.storyOwner.createMany({
			data: ids.flatMap(storyId => [
				{ storyId, userId: users.owner.id, createdAt: new Date(at + 1) },
				{ storyId, userId: users.member.id, createdAt: new Date(at) },
			]),
		})
		const pair = [users.member.email, users.owner.email]

		const request = new Request(`http://localhost/tracker/${big.id}`, { headers: { Cookie: users.owner.cookie } })
		const { currentStories } = (await boardLoader({ request, params: { projectId: big.id }, context })).data
		expect(currentStories).toHaveLength(250)
		expect(currentStories.every(s => s.owners.map(o => o.email).join() === pair.join())).toBe(true)

		const Listed = z.object({ stories: z.array(z.object({ owners: z.array(z.string()) })), totalCount: z.number() })
		const listed = Listed.parse(okOf(await runTool(listStories, { projectId: big.id, owner: 'me', limit: 200 }, agents.owner)))
		expect(listed).toMatchObject({ totalCount: 250 })
		expect(listed.stories).toHaveLength(200)
		expect(listed.stories.every(s => s.owners.join() === pair.join())).toBe(true)

		const exported = await loadExportStories(prisma, big.id)
		expect(exported).toHaveLength(250)
		expect(exported.every(s => s.owners.join() === pair.join())).toBe(true)
	}, 30_000)
})

describe('moving a story', () => {
	it('drops owners who can’t do work in the target project', async () => {
		const target = await prisma.project.create({ data: { name: 'Elsewhere', userId: users.owner.id } })
		await prisma.projectMember.create({ data: { projectId: target.id, userId: users.owner.id, role: 'owner' } })
		const storyId = await newStory('Travelling', 'started')
		await runTool(updateStory, { projectId, storyId, owners: [users.owner.email, users.member.email] }, agents.owner)
		okOf(await runTool(moveStory, { projectId, storyId, toProjectId: target.id }, agents.owner))
		expect(await ownerIds(storyId)).toEqual([users.owner.id])
		const dropped = await prisma.storyEvent.findFirst({ where: { storyId, field: 'owner', newValue: null } })
		expect(dropped?.oldValue).toBe(users.member.email)
	})
})
