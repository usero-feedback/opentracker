// Boards are sent without descriptions; a route of their own has them, under the board's rules
import type { PrismaClient } from '@prisma/client'
import type { AppLoadContext } from 'react-router'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { z } from 'zod'
import { DESCRIPTIONS_PER_REQUEST } from '~/live/descriptions'
import { action, loader as boardLoader } from '~/routes/tracker.$projectId'
import { loader } from '~/routes/tracker.$projectId_.descriptions'
import { jsonToFormData } from '~/utils/deserialise'
import { createTrackerDb } from '~/utils/tracker-db.server'
import { createTestDb, rowReadingClient } from './d1'
import { sessionCookie, testContext } from './context'

const Answer = z.object({ descriptions: z.array(z.object({ id: z.string(), version: z.number(), text: z.string() })) })
const DAY = 24 * 60 * 60 * 1000
const STATES = ['unstarted', 'unscheduled', 'started', 'accepted', 'closed']
const text = (id: string) => `Secret words of ${id}\n- [x] one\n- [ ] two`

let prisma: PrismaClient
let dispose: () => Promise<void>
let db: Awaited<ReturnType<typeof createTestDb>>['db']
let context: AppLoadContext
const cookies: Record<'owner' | 'viewer' | 'stranger', string> = { owner: '', viewer: '', stranger: '' }

beforeAll(async () => {
	;({ prisma, db, dispose } = await createTestDb())
	context = testContext(db)
	const [owner, viewer, stranger] = await Promise.all(
		['owner', 'viewer', 'stranger'].map(name => prisma.user.create({ data: { email: `${name}@example.com`, password: 'x' } })),
	)
	for (const id of ['open', 'private']) {
		await prisma.project.create({
			data: {
				id,
				name: id,
				userId: owner.id,
				isPublic: id === 'open',
				nextStoryNumber: 100,
				createdAt: new Date(Date.now() - 60 * DAY),
				members: {
					create: [
						{ userId: owner.id, role: 'owner' },
						{ userId: viewer.id, role: 'viewer' },
					],
				},
			},
		})
		await prisma.story.createMany({
			data: STATES.map((state, i) => ({
				id: `${id}-${state}`,
				projectId: id,
				number: i + 1,
				title: `A story ${state}`,
				description: text(`${id}-${state}`),
				type: 'feature',
				state,
				// Accepted long ago, so only a link shows it
				acceptedAt: state === 'accepted' ? new Date(Date.now() - 50 * DAY) : null,
			})),
		})
	}
	const people = { owner, viewer, stranger }
	for (const who of ['owner', 'viewer', 'stranger'] as const) cookies[who] = await sessionCookie(context, people[who])
})

afterAll(async () => {
	await prisma.$disconnect()
	await dispose()
})

type Who = keyof typeof cookies | null
const headers = (who: Who) => new Headers(who ? { Cookie: cookies[who] } : {})

async function board(projectId: string, who: Who, search = '') {
	const request = new Request(`http://localhost/tracker/${projectId}${search}`, { headers: headers(who) })
	return (await boardLoader({ request, params: { projectId }, context })).data
}

async function ask(projectId: string, who: Who, ids: string[]) {
	const query = new URLSearchParams(ids.map(id => ['story', id]))
	const request = new Request(`http://localhost/tracker/${projectId}/descriptions?${query}`, { headers: headers(who) })
	const res = await loader({ request, params: { projectId }, context }).catch((thrown: unknown) => {
		if (thrown instanceof Response) return thrown
		throw thrown
	})
	return { status: res.status, stories: res.ok ? Answer.parse(await res.json()).descriptions : await res.text() }
}

const act = (projectId: string, body: Record<string, unknown>) =>
	action({
		request: new Request(`http://localhost/tracker/${projectId}`, {
			method: 'POST',
			headers: headers('owner'),
			body: jsonToFormData(body),
		}),
		params: { projectId },
		context,
	})

describe('a board', () => {
	it.each<[string, Who, string]>([
		['a member', 'owner', ''],
		['a viewer', 'viewer', ''],
		['a visitor', null, ''],
		['a member on Done', 'owner', '?view=done'],
	])('sends %s no description, only the tasks in it', async (_, who, search) => {
		const answer = await board('open', who, search)
		expect(JSON.stringify(answer)).not.toContain('Secret words')
		expect(answer.currentStories.map(s => s.tasks)).toEqual([
			{ done: 1, total: 2 },
			{ done: 1, total: 2 },
		])
		expect(answer.iceboxStories[0].tasks).toEqual({ done: 1, total: 2 })
		expect(answer.openDescription).toBeNull()
	})

	it.each(STATES.flatMap((state, i) => [[state, i + 1, 'owner'] as const, [state, i + 1, null] as const]))(
		'sends the description of the %s story its link names (?story=%i) to %s, and no other',
		async (state, number, who) => {
			const id = `open-${state}`
			const answer = await board('open', who, `?story=${number}`)
			const { updatedAt } = await prisma.story.findUniqueOrThrow({ where: { id } })
			expect(answer.openDescription).toEqual({ id, version: updatedAt.getTime(), text: text(id) })
			expect(JSON.stringify(answer).split('Secret words')).toHaveLength(2)
		},
	)
})

describe('the descriptions route', () => {
	it('answers with the stories asked for, each with the version the board has', async () => {
		const { currentStories } = await board('private', 'owner')
		const { status, stories } = await ask(
			'private',
			'owner',
			currentStories.map(s => s.id),
		)
		expect(status).toBe(200)
		expect(stories).toHaveLength(2)
		expect(stories).toEqual(
			expect.arrayContaining(currentStories.map(s => ({ id: s.id, version: s.updatedAt.getTime(), text: text(s.id) }))),
		)
	})

	it('lets in whoever may see the board, and answers a private one like a missing one', async () => {
		const id = 'private-unstarted'
		expect(await ask('private', 'viewer', [id])).toMatchObject({ status: 200, stories: [{ id }] })
		expect(await ask('open', null, ['open-unstarted'])).toMatchObject({ status: 200, stories: [{ id: 'open-unstarted' }] })
		expect(await ask('open', 'stranger', ['open-unstarted'])).toMatchObject({ status: 200 })
		const missing = await ask('no-such-board', 'stranger', [id])
		expect(missing.status).toBe(404)
		expect(await ask('private', 'stranger', [id])).toEqual(missing)
		expect(await ask('private', null, [id])).toEqual(missing)
	})

	it("leaves out other projects' stories, even to someone who may read both", async () => {
		expect((await ask('open', null, ['private-unstarted'])).stories).toEqual([])
		expect((await ask('open', 'owner', ['private-unstarted', 'open-started', 'nothing'])).stories).toMatchObject([
			{ id: 'open-started' },
		])
	})

	it('reads the stories asked for, however many the project has', async () => {
		const { id: userId } = await prisma.user.findFirstOrThrow()
		await prisma.project.create({ data: { id: 'big', name: 'big', userId } })
		const all = Array.from({ length: 600 }, (_, i) => `big-${i}`)
		for (let i = 0; i < all.length; i += 200) {
			const rows = all.slice(i, i + 200).map((id, j) => ({ id, number: i + j + 1 }))
			await prisma.story.createMany({
				data: rows.map(row => ({ ...row, projectId: 'big', title: 'One', type: 'feature', state: 'unscheduled' })),
			})
		}
		const { client, rows } = rowReadingClient(db)
		const asked = all.slice(0, DESCRIPTIONS_PER_REQUEST)
		expect(await createTrackerDb(client, 'big').getDescriptions(asked)).toHaveLength(asked.length)
		await client.$disconnect()
		// Each is a row in the index and one in the table
		expect(rows()).toBeLessThanOrEqual(2 * asked.length)
	})

	it('refuses to be asked about nothing, or about too many', async () => {
		const many = Array.from({ length: DESCRIPTIONS_PER_REQUEST + 1 }, (_, i) => `s${i}`)
		expect((await ask('open', null, [])).status).toBe(400)
		expect((await ask('open', null, many)).status).toBe(400)
		expect((await ask('open', null, many.slice(1))).status).toBe(200)
	})
})

describe('a save from a tab opened before boards came without descriptions', () => {
	it.each(['…', ''])('is refused when it began from %j, which is not the text', async baseDescription => {
		const storyId = 'private-unstarted'
		for (const description of ['', 'Typed over it']) {
			const answer = await act('private', { type: 'update', storyId, description, baseDescription, sent: [] })
			expect(answer.init?.status).toBe(409)
		}
		expect((await prisma.story.findUniqueOrThrow({ where: { id: storyId } })).description).toBe(text(storyId))
	})
})

describe("a story's version", () => {
	it('moves with every write of its description', async () => {
		const storyId = 'private-started'
		const long = new Date('2026-01-01')
		const writes: Array<[string, () => Promise<unknown>]> = [
			['a tick', () => act('private', { type: 'toggleTask', storyId, line: 2, text: 'two', done: true })],
			[
				'an edit',
				() => act('private', { type: 'update', storyId, description: 'Mine', baseDescription: text(storyId), sent: [] }),
			],
			['an edit that names no base', () => act('private', { type: 'update', storyId, description: 'Theirs' })],
			[
				'a revert',
				async () => {
					const event = await prisma.storyEvent.findFirstOrThrow({ where: { storyId, field: 'description', newValue: 'Theirs' } })
					return act('private', { type: 'revert', eventId: event.id })
				},
			],
		]
		for (const [name, write] of writes) {
			const { description } = await prisma.story.update({ where: { id: storyId }, data: { updatedAt: long } })
			await write()
			const after = await prisma.story.findUniqueOrThrow({ where: { id: storyId } })
			expect(after.description, name).not.toBe(description)
			expect(after.updatedAt.getTime(), name).toBeGreaterThan(long.getTime())
		}
	})
})
