import type { PrismaClient } from '@prisma/client'
import type { AppLoadContext } from 'react-router'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createTestDb } from '~/test/d1'
import { ownerMembership } from '~/utils/members.server'
import { sessionCookie, testContext } from '~/test/context'
import { liveSocketPath } from './messages'
import { handleLiveSocket, liveSocketProjectId } from './socket.server'

let prisma: PrismaClient
let dispose: () => Promise<void>
let context: AppLoadContext
let ownerCookie: string
let strangerCookie: string
const ids = { publicProject: '', privateProject: '', owner: '' }
const forwarded: Request[] = []

beforeAll(async () => {
	const db = await createTestDb()
	prisma = db.prisma
	dispose = db.dispose
	const base = testContext(db.db)
	const stub = {
		fetch: vi.fn((request: Request) => {
			forwarded.push(request)
			return Promise.resolve(new Response('upgraded'))
		}),
	}
	const fakeLive = { idFromName: (name: string) => name, get: () => stub }
	// The handler only calls idFromName, get and fetch on the binding
	const env = { ...base.cloudflare.env, BOARD_LIVE: fakeLive as unknown as Env['BOARD_LIVE'] }
	context = { cloudflare: { ...base.cloudflare, env }, liveChanges: new Set<string>(), webhookEvents: [] }
	const [owner, stranger] = await Promise.all([
		prisma.user.create({ data: { email: 'owner@example.com', password: 'x' } }),
		prisma.user.create({ data: { email: 'stranger@example.com', password: 'x' } }),
	])
	const [publicProject, privateProject] = await Promise.all([
		prisma.project.create({ data: { name: 'Open', userId: owner.id, isPublic: true, members: ownerMembership(owner.id) } }),
		prisma.project.create({ data: { name: 'Secret', userId: owner.id, members: ownerMembership(owner.id) } }),
	])
	Object.assign(ids, { publicProject: publicProject.id, privateProject: privateProject.id, owner: owner.id })
	;[ownerCookie, strangerCookie] = await Promise.all([sessionCookie(context, owner), sessionCookie(context, stranger)])
})

afterAll(async () => {
	await prisma.$disconnect()
	await dispose()
})

function open(projectId: string, cookie: string | null, headers: Record<string, string> = {}) {
	const all = new Headers({ Upgrade: 'websocket', Host: 'localhost:5215', Origin: 'http://localhost:5215', ...headers })
	if (cookie) all.set('Cookie', cookie)
	forwarded.length = 0
	return handleLiveSocket(new Request(`http://localhost/tracker/${projectId}/live`, { headers: all }), context, projectId)
}

describe('liveSocketProjectId', () => {
	it('round trips the project id and matches nothing else', () => {
		expect(liveSocketProjectId(liveSocketPath('abc123'))).toBe('abc123')
		expect(liveSocketProjectId('/tracker/abc123')).toBeNull()
		expect(liveSocketProjectId('/tracker/abc/123/live')).toBeNull()
		expect(liveSocketProjectId('/tracker//live')).toBeNull()
	})
})

describe('handleLiveSocket', () => {
	it('lets the owner in on any board and anyone in on a public one, telling the object which', async () => {
		expect(await (await open(ids.privateProject, ownerCookie)).text()).toBe('upgraded')
		expect(new URL(forwarded[0]?.url ?? '').searchParams.get('access')).toBe('owner')
		expect(new URL(forwarded[0]?.url ?? '').searchParams.get('userId')).toBe(ids.owner)

		for (const cookie of [strangerCookie, null]) {
			expect((await open(ids.publicProject, cookie)).status).toBe(200)
			expect(new URL(forwarded[0]?.url ?? '').searchParams.get('access')).toBe('public')
			// The public's sockets carry no user, so nobody's removal can target them
			expect(new URL(forwarded[0]?.url ?? '').searchParams.get('userId')).toBeNull()
			expect(forwarded[0]?.headers.get('Upgrade')).toBe('websocket')
		}
	})

	it('refuses a private board to anyone but its owner, the same as a missing one', async () => {
		for (const cookie of [strangerCookie, null]) {
			expect((await open(ids.privateProject, cookie)).status).toBe(404)
		}
		expect((await open('missing', ownerCookie)).status).toBe(404)
		expect(forwarded).toHaveLength(0)
	})

	it('refuses other sites and plain requests', async () => {
		expect((await open(ids.publicProject, ownerCookie, { Origin: 'https://evil.example' })).status).toBe(403)
		expect((await open(ids.publicProject, ownerCookie, { Origin: 'null' })).status).toBe(403)
		expect((await open(ids.publicProject, ownerCookie, { Upgrade: 'h2c' })).status).toBe(426)
		expect(forwarded).toHaveLength(0)
	})

	it('drops anything the visitor put in the query string', async () => {
		const request = new Request(`http://localhost/tracker/${ids.publicProject}/live?access=owner`, {
			headers: { Upgrade: 'websocket' },
		})
		forwarded.length = 0
		await handleLiveSocket(request, context, ids.publicProject)
		expect(new URL(forwarded[0]?.url ?? '').searchParams.get('access')).toBe('public')
	})
})
