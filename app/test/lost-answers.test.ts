// A write can land and its answer be lost on the way back. Boards have to be told all the same, or they stay as they were
import type { AppLoadContext } from 'react-router'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { action } from '~/routes/tracker.$projectId'
import { jsonToFormData } from '~/utils/deserialise'
import { sessionCookie, testContext } from './context'
import { createFarDb } from './far-db'

vi.mock('@aws-sdk/client-ses', () => ({ SESClient: class {}, SendEmailCommand: class {} }))

const far = createFarDb()
const prisma = far.newClient()
let cookie: string

beforeAll(async () => {
	const owner = await prisma.user.create({ data: { email: 'ana@example.com', password: 'x' } })
	cookie = await sessionCookie(testContext(far.db), owner)
	await prisma.project.create({
		data: { id: 'p1', name: 'Acme', userId: owner.id, members: { create: { userId: owner.id, role: 'owner' } } },
	})
})
afterAll(async () => {
	vi.restoreAllMocks()
	await prisma.$disconnect()
	far.close()
})

/** The database, where the first write of a story lands and then fails. */
function losingDb() {
	const state = { lost: '' }
	const db = {
		...far.db,
		prepare: (sql: string) => {
			const statement = far.db.prepare(sql)
			if (state.lost !== '' || !/^(INSERT|UPDATE).*`(Story|Comment)`/s.test(sql)) return statement
			state.lost = sql
			const lose = (bound: typeof statement): typeof statement => ({
				bind: (...values) => lose(bound.bind(...values)),
				raw: options => bound.raw(options).then(() => Promise.reject(new Error('D1 lost the answer'))),
				run: () => bound.run().then(() => Promise.reject(new Error('D1 lost the answer'))),
				all: () => bound.all().then(() => Promise.reject(new Error('D1 lost the answer'))),
				first: () => bound.first().then(() => Promise.reject(new Error('D1 lost the answer'))),
			})
			return lose(statement)
		},
	}
	return { db, state }
}

describe('boards hear of a write whose answer was lost', () => {
	it.each<[string, Record<string, unknown>, Record<string, unknown>]>([
		['a new title', { type: 'update', title: 'New', baseTitle: 'Old' }, { title: 'New' }],
		[
			'a new description',
			{ type: 'update', description: 'New words', baseDescription: '- [ ] one' },
			{ description: 'New words' },
		],
		['a ticked task', { type: 'toggleTask', line: 0, text: 'one', done: true }, { description: '- [x] one' }],
		['a note on what blocks it', { type: 'setBlocked', reason: 'Waiting' }, { blockedReason: 'Waiting' }],
		['an estimate', { type: 'update', storyType: 'feature', points: '2' }, { points: 2 }],
		['a start', { type: 'transition', action: 'start' }, { state: 'started' }],
		['a priority', { type: 'togglePriority' }, { priority: true }],
	])('%s', async (_, save, saved) => {
		vi.spyOn(console, 'error').mockImplementation(() => {})
		const last = await prisma.story.count()
		const { id } = await prisma.story.create({
			data: {
				projectId: 'p1',
				number: last + 1,
				title: 'Old',
				description: '- [ ] one',
				type: 'feature',
				state: 'unstarted',
				points: 1,
				iteration: 1,
			},
		})
		const { db, state } = losingDb()
		const context: AppLoadContext = testContext(db)
		const body = jsonToFormData({ ...save, storyId: id })
		const request = new Request('http://localhost/tracker/p1', { method: 'POST', headers: { Cookie: cookie }, body })
		await action({ request, params: { projectId: 'p1' }, context }).catch(() => {})
		expect(state.lost, 'a write lost its answer').not.toBe('')
		expect(await prisma.story.findUnique({ where: { id } })).toMatchObject(saved)
		expect([...(context.liveChanges.get('p1') ?? [])]).toContain(id)
	})
})
