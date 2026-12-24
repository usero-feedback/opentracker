import type { PrismaClient } from '@prisma/client'
import type { AppLoadContext } from 'react-router'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { z } from 'zod'
import { applyPush } from '~/github/apply.server'
import { PushPayload } from '~/github/payload'
import { resetToolCallRateLimit } from '~/mcp/rateLimit'
import { createStory } from '~/mcp/tools/createStory'
import { getStory } from '~/mcp/tools/getStory'
import { listStories } from '~/mcp/tools/listStories'
import { moveStory } from '~/mcp/tools/moveStory'
import { nextStory } from '~/mcp/tools/nextStory'
import { updateStory } from '~/mcp/tools/updateStory'
import type { McpContext } from '~/mcp/types'
import { action, loader } from '~/routes/tracker.$projectId'
import { jsonToFormData } from '~/utils/deserialise'
import { finishStamp, type StoryState } from '~/utils/tracker-db.server'
import { readMoves } from '~/utils/undo'
import { sessionCookie, testContext } from './context'
import { applyMigrations, createEmptyDb, createTestDb, MIGRATION_FILES } from './d1'
import { pushPayload } from './github-payloads'
import { mcpContext, okOf, runTool } from './mcp'

const SIX_DAYS_AGO = new Date(Date.now() - 6 * 24 * 60 * 60 * 1000)

let test: Awaited<ReturnType<typeof createTestDb>>
let prisma: PrismaClient
let context: AppLoadContext
let user: { id: string; email: string }
let cookie: string
let agent: McpContext
let projectId: string

beforeAll(async () => {
	test = await createTestDb()
	prisma = test.prisma
	context = testContext(test.db)
	user = await prisma.user.create({ data: { email: 'me@example.com', password: 'x' } })
	cookie = await sessionCookie(context, user)
	agent = await mcpContext(prisma, user)
})
afterAll(async () => {
	await prisma.$disconnect()
	await test.dispose()
})

const newProject = async () =>
	(
		await prisma.project.create({
			data: { name: 'Waiting', userId: user.id, nextStoryNumber: 2, members: { create: { userId: user.id, role: 'owner' } } },
		})
	).id
beforeEach(async () => {
	projectId = await newProject()
	resetToolCallRateLimit()
})

async function add(state: StoryState, finishedAt: Date | null = null): Promise<string> {
	const { id } = await prisma.story.create({
		data: {
			projectId,
			number: 1,
			title: 'Tax',
			type: 'feature',
			state,
			finishedAt,
			iteration: state === 'unscheduled' ? null : 1,
			acceptedAt: state === 'accepted' ? new Date() : null,
		},
	})
	return id
}
const stored = async (id: string) => (await prisma.story.findUniqueOrThrow({ where: { id } })).finishedAt
async function act(body: Record<string, unknown>) {
	const request = new Request(`http://localhost/tracker/${projectId}`, {
		method: 'POST',
		headers: { Cookie: cookie },
		body: jsonToFormData(body),
	})
	const result = await action({ request, params: { projectId }, context })
	expect(result.init?.status ?? 200).toBe(200)
}
const board = async (as: string | null = cookie) =>
	(
		await loader({
			request: new Request(`http://localhost/tracker/${projectId}`, { headers: as ? { Cookie: as } : {} }),
			params: { projectId },
			context,
		})
	).data
const Out = z.object({ finishedAt: z.iso.datetime().nullable() })
const shown = async (id: string) => Out.parse(okOf(await runTool(getStory, { projectId, storyId: id }, agent))).finishedAt
const isNow = (date: Date | null) => date !== null && Math.abs(date.getTime() - Date.now()) < 60_000

const OPEN = ['unscheduled', 'unstarted', 'started', 'finished', 'delivered', 'rejected'] as const satisfies readonly StoryState[]
const WAITING: readonly StoryState[] = ['finished', 'delivered']

describe('finishStamp', () => {
	const now = new Date()
	it('sets it on entering, keeps it to delivered and out of accepted or closed, and clears it when sent back', () => {
		for (const to of WAITING) {
			for (const from of ['unscheduled', 'unstarted', 'started', 'rejected'])
				// Whatever a version before this one left there is out of date
				expect(finishStamp({ state: from, finishedAt: SIX_DAYS_AGO }, to, now), `${from} to ${to}`).toBe(now)
			for (const from of WAITING) expect(finishStamp({ state: from, finishedAt: null }, to, now)).toBeUndefined()
			for (const from of ['accepted', 'closed']) {
				expect(finishStamp({ state: from, finishedAt: SIX_DAYS_AGO }, to, now)).toBe(SIX_DAYS_AGO)
				expect(finishStamp({ state: from, finishedAt: null }, to, now)).toBe(now)
			}
		}
		for (const to of ['unscheduled', 'unstarted', 'started', 'rejected'] as const)
			expect(finishStamp({ state: 'delivered', finishedAt: SIX_DAYS_AGO }, to, now)).toBeNull()
		for (const to of ['accepted', 'closed', undefined] as const)
			expect(finishStamp({ state: 'delivered', finishedAt: SIX_DAYS_AGO }, to, now)).toBeUndefined()
	})
})

const ways: Array<[string, (id: string, to: StoryState) => Promise<unknown>]> = [
	['the board', (id, to) => act({ type: 'update', storyId: id, state: to })],
	['the MCP', async (id, to) => okOf(await runTool(updateStory, { projectId, storyId: id, state: to }, agent))],
]
describe.each(ways)('through %s', (_, set) => {
	it.each(OPEN.filter(s => !WAITING.includes(s)).flatMap(from => WAITING.map(to => ({ from, to }))))(
		'$from to $to sets it',
		async ({ from, to }) => {
			const id = await add(from)
			await set(id, to)
			expect(isNow(await stored(id))).toBe(true)
			expect(await shown(id)).toBe((await stored(id))?.toISOString())
		},
	)

	it('finished to delivered keeps it, and one nobody knows stays unknown', async () => {
		const id = await add('finished', SIX_DAYS_AGO)
		await set(id, 'delivered')
		expect(await stored(id)).toEqual(SIX_DAYS_AGO)
		await prisma.story.update({ where: { id }, data: { state: 'finished', finishedAt: null } })
		await set(id, 'delivered')
		expect(await stored(id)).toBeNull()
	})

	it.each(['unscheduled', 'unstarted', 'started', 'rejected'] as const)('delivered to %s clears it', async to => {
		const id = await add('delivered', SIX_DAYS_AGO)
		await set(id, to)
		expect(await stored(id)).toBeNull()
	})

	it.each(['accepted', 'closed'] as const)('delivered to %s shows none', async to => {
		const id = await add('delivered', SIX_DAYS_AGO)
		if (to === 'closed') await act({ type: 'close', storyId: id })
		else await set(id, to)
		expect(await shown(id)).toBeNull()
	})
})

describe('every other way a state changes', () => {
	it('the buttons, and a drag to the icebox', async () => {
		const id = await add('started')
		await act({ type: 'transition', storyId: id, action: 'finish' })
		const finishedAt = await stored(id)
		expect(isNow(finishedAt)).toBe(true)
		await act({ type: 'transition', storyId: id, action: 'deliver' })
		expect(await stored(id)).toEqual(finishedAt)
		await act({ type: 'reorder', storyId: id, from: 'current', column: 'icebox', above: [], below: [], at: 0 })
		expect(await stored(id)).toBeNull()
	})

	it('a story filed as finished', async () => {
		const created = Out.extend({ id: z.string() }).parse(
			okOf(await runTool(createStory, { projectId, title: 'Done already', state: 'finished' }, agent)),
		)
		expect(created.finishedAt).toBe((await stored(created.id))?.toISOString())
	})

	it('next_story taking a rejected one', async () => {
		const id = await add('rejected', SIX_DAYS_AGO)
		okOf(await runTool(nextStory, { projectId }, agent))
		expect(await stored(id)).toBeNull()
	})

	it('a commit on GitHub', async () => {
		const id = await add('started')
		const push = PushPayload.parse(pushPayload([{ message: '[Finishes #1] tax' }]))
		await applyPush(prisma, projectId, push)
		expect((await prisma.story.findUniqueOrThrow({ where: { id } })).state).toBe('finished')
		expect(isNow(await stored(id))).toBe(true)
	})

	it('reverting an accept, or a close, in history: it waits since it was finished', async () => {
		const id = await add('delivered', SIX_DAYS_AGO)
		for (const leaving of [
			{ type: 'transition', storyId: id, action: 'accept' },
			{ type: 'close', storyId: id },
		]) {
			await act(leaving)
			const last = await prisma.storyEvent.findFirstOrThrow({
				where: { storyId: id, field: 'state' },
				orderBy: { createdAt: 'desc' },
			})
			await act({ type: 'revert', eventId: last.id })
			expect(await prisma.story.findUniqueOrThrow({ where: { id } })).toMatchObject({
				state: 'delivered',
				finishedAt: SIX_DAYS_AGO,
			})
		}
	})

	it('a move to another project keeps it', async () => {
		const id = await add('finished', SIX_DAYS_AGO)
		const toProjectId = await newProject()
		const moved = okOf(await runTool(moveStory, { projectId, storyId: id, toProjectId }, agent))
		expect(Out.parse(moved).finishedAt).toBe(SIX_DAYS_AGO.toISOString())
	})
})

describe('who is told', () => {
	it('the board and list_stories, for finished and delivered only', async () => {
		const id = await add('delivered', SIX_DAYS_AGO)
		expect((await board()).currentStories[0].finishedAt).toEqual(SIX_DAYS_AGO)
		const Listed = z.object({ stories: z.array(Out) })
		const listed = async () => Listed.parse(okOf(await runTool(listStories, { projectId }, agent))).stories[0].finishedAt
		expect(await listed()).toBe(SIX_DAYS_AGO.toISOString())
		// As a version before this one leaves it
		await prisma.story.update({ where: { id }, data: { state: 'started' } })
		expect((await board()).currentStories[0].finishedAt).toBeNull()
		expect(await listed()).toBeNull()
	})

	it('never sends what a story keeps for an undo', async () => {
		const id = await add('started')
		await act({ type: 'transition', storyId: id, action: 'finish' })
		const key = agent.user.apiKey.id
		await prisma.story.update({ where: { id }, data: { startedByKeyId: key } })
		await act({ type: 'transition', storyId: id, action: 'deliver' })
		const { recentMoves } = await prisma.story.findUniqueOrThrow({ where: { id } })
		const [move] = readMoves(recentMoves)
		expect(move).toMatchObject({ by: user.id, before: { startedByKeyId: key } })
		await prisma.project.update({ where: { id: projectId }, data: { isPublic: true } })
		const sent = [await board(), await board(null), okOf(await runTool(getStory, { projectId, storyId: id }, agent))]
		for (const text of sent.map(s => JSON.stringify(s)))
			for (const secret of ['recentMoves', move.id, key]) expect(text).not.toContain(secret)
	})

	it('a visitor to a public board, who learns since when it waits and nothing of who did what', async () => {
		await add('delivered', SIX_DAYS_AGO)
		await prisma.project.update({ where: { id: projectId }, data: { isPublic: true } })
		const [seen] = (await board(null)).currentStories
		expect(seen).toMatchObject({ finishedAt: SIX_DAYS_AGO, waitedDays: 6 })
		const [mine] = (await board()).currentStories
		expect(Object.keys(seen).sort()).toEqual(Object.keys(mine).sort())
		expect(JSON.stringify(seen)).not.toContain(user.id)
	})
})

describe('migration 0031', () => {
	it('fills it from history for stories waiting now, and leaves the rest and updatedAt alone', async () => {
		const { db, dispose } = await createEmptyDb()
		try {
			await applyMigrations(
				db,
				MIGRATION_FILES.filter(f => f < '0031'),
			)
			const at = (day: number) => `2026-12-${String(day).padStart(2, '0')}T10:00:00.000+00:00`
			await db
				.prepare(`INSERT INTO "User" ("id", "email", "password", "updatedAt") VALUES ('u', 'u@example.com', 'x', ?)`)
				.bind(at(1))
				.run()
			await db.prepare(`INSERT INTO "Project" ("id", "name", "userId", "updatedAt") VALUES ('p', 'P', 'u', ?)`).bind(at(1)).run()
			// The state it is in now, its state changes by day, and the day it should wait since
			const stories: Record<string, [state: string, changes: Array<[string, number]>, since: number | null]> = {
				finished: [
					'finished',
					[
						['started', 1],
						['finished', 2],
					],
					2,
				],
				delivered: [
					'delivered',
					[
						['started', 1],
						['finished', 2],
						['delivered', 5],
					],
					2,
				],
				straight: ['delivered', [['delivered', 4]], 4],
				reworked: [
					'finished',
					[
						['finished', 2],
						['delivered', 3],
						['rejected', 4],
						['started', 5],
						['finished', 7],
					],
					7,
				],
				unaccepted: [
					'delivered',
					[
						['finished', 2],
						['delivered', 3],
						['accepted', 4],
						['delivered', 6],
					],
					2,
				],
				silent: ['finished', [], null],
				lost: [
					'finished',
					[
						['finished', 2],
						['started', 3],
					],
					null,
				],
				started: [
					'started',
					[
						['finished', 2],
						['started', 3],
					],
					null,
				],
				accepted: [
					'accepted',
					[
						['finished', 2],
						['accepted', 3],
					],
					null,
				],
			}
			let number = 0
			for (const [id, [state, changes]] of Object.entries(stories)) {
				await db
					.prepare(
						`INSERT INTO "Story" ("id", "number", "projectId", "title", "type", "state", "updatedAt") VALUES (?, ?, 'p', ?, 'feature', ?, ?)`,
					)
					.bind(id, ++number, id, state, at(9))
					.run()
				const rows = [...changes.map(([to, day]) => ({ field: 'state', to, day })), { field: 'title', to: 'finished', day: 8 }]
				for (const { field, to, day } of rows)
					await db
						.prepare(
							`INSERT INTO "StoryEvent" ("id", "storyId", "projectId", "actorLabel", "field", "newValue", "createdAt") VALUES (?, ?, 'p', 'u', ?, ?, ?)`,
						)
						.bind(crypto.randomUUID(), id, field, to, at(day))
						.run()
			}
			await applyMigrations(
				db,
				MIGRATION_FILES.filter(f => f.startsWith('0031')),
			)
			const { results } = await db.prepare(`SELECT "id", "finishedAt", "recentMoves", "updatedAt" FROM "Story"`).all()
			const expected = Object.entries(stories).map(([id, [, , since]]) => ({
				id,
				finishedAt: since === null ? null : at(since),
				recentMoves: null,
				updatedAt: at(9),
			}))
			expect(results).toHaveLength(expected.length)
			expect(results).toEqual(expect.arrayContaining(expected))
		} finally {
			await dispose()
		}
	})
})
