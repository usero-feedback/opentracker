import type { PrismaClient } from '@prisma/client'
import type { AppLoadContext } from 'react-router'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { z } from 'zod'
import { action } from '~/routes/tracker.$projectId'
import { jsonToFormData } from '~/utils/deserialise'
import { sessionCookie, testContext } from './context'
import { createTestDb } from './d1'

// The board shows a comment under an id of its own before it is saved

let test: Awaited<ReturnType<typeof createTestDb>>
let prisma: PrismaClient
let context: AppLoadContext
const cookies: Record<string, string> = {}
const ids: Record<string, string> = {}

beforeAll(async () => {
	test = await createTestDb()
	prisma = test.prisma
	context = testContext(test.db)
	const [ann, bo, vic] = await Promise.all(
		['ann', 'bo', 'vic'].map(name => prisma.user.create({ data: { email: `${name}@example.com`, password: 'x' } })),
	)
	for (const [name, user] of Object.entries({ ann, bo, vic })) {
		cookies[name] = await sessionCookie(context, user)
		ids[name] = user.id
	}
	const project = (id: string, members: { userId: string; role: string }[]) =>
		prisma.project.create({ data: { id, name: id, userId: ann.id, isPublic: true, members: { create: members } } })
	await project('ours', [
		{ userId: ann.id, role: 'owner' },
		{ userId: bo.id, role: 'member' },
		{ userId: vic.id, role: 'viewer' },
	])
	await project('theirs', [{ userId: bo.id, role: 'owner' }])
	for (const [id, projectId] of [
		['s1', 'ours'],
		['s2', 'ours'],
		['t1', 'theirs'],
	]) {
		await prisma.story.create({
			data: { id, projectId, number: Number(id[1]), title: id, type: 'feature', state: 'unstarted', position: 1 },
		})
	}
})
afterAll(async () => {
	await prisma.$disconnect()
	await test.dispose()
})
// What the webhooks and the open boards would hear
const told = () => ({ webhooks: context.webhookEvents.length, boards: [...context.liveChanges] })
const forget = () => {
	context.webhookEvents.length = 0
	context.liveChanges.clear()
}

beforeEach(async () => {
	await prisma.comment.deleteMany()
	await prisma.story.updateMany({ data: { state: 'unstarted' } })
	forget()
})

async function post(
	body: Record<string, unknown>,
	{ as = 'ann', projectId = 'ours' }: { as?: string | null; projectId?: string } = {},
) {
	const request = new Request(`http://localhost/tracker/${projectId}`, {
		method: 'POST',
		headers: as === null ? {} : { Cookie: cookies[as] },
		body: jsonToFormData({ type: 'addComment', storyId: 's1', content: 'Hello', ...body }),
	})
	const { data, init } = await action({ request, params: { projectId }, context })
	const answer = z.object({ comments: z.array(z.object({ id: z.string() })) }).safeParse(data).data
	return { status: init?.status ?? 200, comments: answer?.comments.map(c => c.id) }
}
const saved = async () =>
	(await prisma.comment.findMany({ orderBy: { createdAt: 'asc' } })).map(({ id, storyId, content }) => ({ id, storyId, content }))

const ID = 'a81bc81b-dead-4e5d-abff-90865d1e13b1'

describe('a comment with an id from the browser', () => {
	it('is saved under it and answered with it; without one the server picks', async () => {
		expect(await post({ id: ID })).toEqual({ status: 200, comments: [ID] })
		const older = await post({ content: 'From an old tab' })
		expect(older.comments).toHaveLength(2)
		expect(await saved()).toMatchObject([{ id: ID, content: 'Hello' }, { content: 'From an old tab' }])
	})

	it('sent twice, even at once, is saved and announced once', async () => {
		const both = await Promise.all([post({ id: ID }), post({ id: ID })])
		expect(both.map(r => r.status)).toEqual([200, 200])
		expect(await post({ id: ID })).toEqual({ status: 200, comments: [ID] })
		expect(await saved()).toEqual([{ id: ID, storyId: 's1', content: 'Hello' }])
		expect(told()).toEqual({ webhooks: 1, boards: ['ours'] })
	})

	it.each<[string, Record<string, unknown>, { as?: string; projectId?: string }]>([
		['with other words', { content: 'Changed' }, {}],
		['on another story', { storyId: 's2' }, {}],
		['by someone else', {}, { as: 'bo' }],
		['from another project', { storyId: 't1' }, { as: 'bo', projectId: 'theirs' }],
	])('can not touch the comment that has it, %s', async (_, body, who) => {
		await post({ id: ID })
		forget()
		expect(await post({ id: ID, ...body }, who)).toEqual({ status: 409, comments: undefined })
		expect(await saved()).toEqual([{ id: ID, storyId: 's1', content: 'Hello' }])
		expect(told()).toEqual({ webhooks: 0, boards: [] })
	})

	it('must be a real one, on a story of this project, by someone who can comment', async () => {
		expect((await post({ id: 'mine' })).status).toBe(400)
		expect((await post({ id: '' })).status).toBe(400)
		expect((await post({ id: ID, storyId: 't1' })).status).toBe(404)
		expect((await post({ id: ID }, { as: 'vic' })).status).toBe(403)
		expect((await post({ id: ID }, { as: null })).status).toBe(403)
		expect(await saved()).toEqual([])
	})
})

const SECOND = 'b81bc81b-dead-4e5d-abff-90865d1e13b2'
const THIRD = 'c81bc81b-dead-4e5d-abff-90865d1e13b3'
const contents = async () => (await saved()).map(c => c.content)
const stateOf = async (id: string) => (await prisma.story.findUniqueOrThrow({ where: { id } })).state

describe('several comments at once, from a page that closed', () => {
	const before = [
		{ id: ID, content: 'One' },
		{ id: SECOND, content: 'Two' },
	]

	it('are saved in order, without those that had landed already', async () => {
		await post({ id: ID, content: 'One' })
		forget()
		expect((await post({ id: THIRD, content: 'Three', before })).comments).toEqual([ID, SECOND, THIRD])
		expect(await contents()).toEqual(['One', 'Two', 'Three'])
		expect(told()).toEqual({ webhooks: 2, boards: ['ours'] })
	})
})

describe('a comment that says who wrote it', () => {
	it('is saved for them and refused for anyone else now logged in', async () => {
		expect((await post({ id: ID, author: ids.ann })).status).toBe(200)
		expect((await post({ id: SECOND, author: ids.ann }, { as: 'bo' })).status).toBe(403)
		expect((await post({ type: 'close', content: 'Hi', comments: [], author: ids.ann }, { as: 'bo' })).status).toBe(403)
		expect((await post({ id: SECOND, author: ids.ann }, { as: null })).status).toBe(403)
		expect(await contents()).toEqual(['Hello'])
		expect(await stateOf('s1')).toBe('unstarted')
	})
})

describe('closing with comments that have ids', () => {
	const close = (comments: { id: string; content: string }[], who = {}) =>
		post({ type: 'close', content: comments.map(c => c.content).join('\n\n'), comments, author: ids.ann }, who)

	it('saves each once, whichever of them an earlier try had saved', async () => {
		await post({ id: ID, content: 'One' })
		forget()
		const both = [
			{ id: ID, content: 'One' },
			{ id: SECOND, content: 'Two' },
		]
		expect(await close(both)).toEqual({ status: 200, comments: [ID, SECOND] })
		expect(await contents()).toEqual(['One', 'Two'])
		expect(await stateOf('s1')).toBe('closed')
		// Sent again after its answer was lost
		expect((await close(both)).status).toBe(409)
		expect(await contents()).toEqual(['One', 'Two'])
	})

	it('saves none of them when the story can not be closed', async () => {
		await prisma.story.update({ where: { id: 's1' }, data: { state: 'accepted' } })
		expect((await close([{ id: ID, content: 'One' }])).status).toBe(409)
		expect(await contents()).toEqual([])
	})

	it('neither closes nor saves when an id is some other comment, which stays', async () => {
		await post({ id: SECOND, storyId: 's2', content: 'Elsewhere' })
		forget()
		const refused = await close([
			{ id: ID, content: 'One' },
			{ id: SECOND, content: 'Two' },
		])
		expect(refused.status).toBe(500)
		expect(await contents()).toEqual(['Elsewhere'])
		expect(await stateOf('s1')).toBe('unstarted')
		expect(told().webhooks).toBe(0)
	})

	it('takes just the text from an older tab', async () => {
		expect((await post({ type: 'close', content: 'Plain' })).status).toBe(200)
		expect(await contents()).toEqual(['Plain'])
	})
})
