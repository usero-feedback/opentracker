import type { PrismaClient } from '@prisma/client'
import type { AppLoadContext } from 'react-router'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushProjectChanges, lastChange } from '~/live/announce.server'
import { HeardChanges } from '~/live/heard-changes'
import { MAX_NAMED_STORIES, type NumberedChange } from '~/live/messages'
import { projectChanged } from '~/live/notify.server'
import { getPrisma } from '~/utils/db.server'
import { testContext } from './context'
import { countingClient, createTestDb } from './d1'

let test: Awaited<ReturnType<typeof createTestDb>>
let prisma: PrismaClient
let projectId = ''
let told: Array<{ project: string; change: NumberedChange | undefined }> = []

beforeAll(async () => {
	test = await createTestDb()
	prisma = test.prisma
	await prisma.user.create({ data: { id: 'ana', email: 'ana@example.com', password: 'x' } })
})
afterAll(async () => {
	await prisma.$disconnect()
	await test.dispose()
})
beforeEach(async () => {
	projectId = (await prisma.project.create({ data: { name: 'Acme', userId: 'ana' } })).id
	told = []
})

/** One request, with what it leaves running after its answer. */
function newRequest(db: unknown = test.db): { context: AppLoadContext; settled: () => Promise<unknown> } {
	const context = testContext(db)
	const later: Promise<unknown>[] = []
	context.cloudflare.ctx.waitUntil = work => void later.push(work)
	const board = (project: string) => ({ changed: async (change?: NumberedChange) => void told.push({ project, change }) })
	Object.assign(context.cloudflare.env, { BOARD_LIVE: { idFromName: (name: string) => name, get: board } })
	return { context, settled: () => Promise.all(later) }
}

async function change(stories: readonly string[] | 'everything', project = projectId): Promise<void> {
	const { context, settled } = newRequest()
	projectChanged(getPrisma({ context }), project, stories)
	flushProjectChanges(context)
	await settled()
}

describe('numbering changes', () => {
	it('counts up from 1 by project, and tells the boards the number and the stories', async () => {
		const other = await prisma.project.create({ data: { name: 'Other', userId: 'ana' } })
		expect(await lastChange(prisma, projectId)).toBe(0)
		await change(['a'])
		await change([])
		await change('everything')
		await change(['b'], other.id)
		expect(told).toEqual([
			{ project: projectId, change: { n: 1, stories: ['a'] } },
			{ project: projectId, change: { n: 2, stories: [] } },
			{ project: projectId, change: { n: 3, stories: 'everything' } },
			{ project: other.id, change: { n: 1, stories: ['b'] } },
		])
		expect(await lastChange(prisma, projectId)).toBe(3)
	})

	it('takes one number and one message for all of a request', async () => {
		const { context, settled } = newRequest()
		const client = getPrisma({ context })
		projectChanged(client, projectId, ['a'])
		projectChanged(client, projectId, ['b'])
		flushProjectChanges(context)
		flushProjectChanges(context)
		await settled()
		expect(told).toEqual([{ project: projectId, change: { n: 1, stories: ['a', 'b'] } }])
	})

	it('gives requests that finish together a number each, in one statement', async () => {
		const counting = countingClient(test.db)
		const requests = Array.from({ length: 8 }, () => newRequest(counting.db))
		for (const { context } of requests) {
			projectChanged(getPrisma({ context }), projectId, ['a'])
			flushProjectChanges(context)
		}
		await Promise.all(requests.map(({ settled }) => settled()))
		expect(told.map(({ change }) => change?.n).sort()).toEqual([1, 2, 3, 4, 5, 6, 7, 8])
		expect(counting.sent()).toHaveLength(8)
		await counting.client.$disconnect()
	})

	it('calls more stories than a message names everything', async () => {
		const ids = Array.from({ length: MAX_NAMED_STORIES + 1 }, (_, i) => `s${i}`)
		await change(ids.slice(1))
		await change(ids)
		expect(told.map(({ change }) => change?.stories)).toEqual([ids.slice(1), 'everything'])
	})

	it('waits for nothing: the answer is out before the number is raised', async () => {
		const { context, settled } = newRequest()
		projectChanged(getPrisma({ context }), projectId, ['a'])
		expect(flushProjectChanges(context)).toBeUndefined()
		expect(told).toEqual([])
		await settled()
		expect(told).toHaveLength(1)
	})
})

describe('when the number is slow to be raised', () => {
	it('tells the boards without it, and one raised later leaves a gap for the next change to show', async () => {
		await change(['before'])
		const held = { release: () => {} }
		const slow = countingClient(test.db, sql =>
			sql.includes('BoardChange') ? new Promise<void>(resolve => (held.release = resolve)) : Promise.resolve(),
		)
		const { context, settled } = newRequest(slow.db)
		projectChanged(getPrisma({ context }), projectId, ['slow'])
		flushProjectChanges(context)
		await vi.waitFor(() => expect(told).toHaveLength(2), { timeout: 4_000 })
		expect(told[1].change).toBeUndefined()

		// A board that loaded in full before the number landed, then hears the next change
		const board = { lastChange: await lastChange(prisma, projectId) }
		expect(board.lastChange).toBe(1)
		held.release()
		await settled()
		await change(['after'])
		expect(told).toHaveLength(3)
		expect(told[2].change).toEqual({ n: 3, stories: ['after'] })
		const heard = new HeardChanges()
		heard.hear({ ...told[2].change, stories: ['after'] })
		expect(heard.owedBy(board)).toBe('everything')
		await slow.client.$disconnect()
	})

	it('does so for two slow changes at once, in whichever order their numbers land', async () => {
		await change(['before'])
		const held: Array<() => void> = []
		const slow = countingClient(test.db, sql =>
			sql.includes('BoardChange') ? new Promise<void>(resolve => held.push(resolve)) : Promise.resolve(),
		)
		const requests = ['first', 'second'].map(story => {
			const request = newRequest(slow.db)
			projectChanged(getPrisma({ context: request.context }), projectId, [story])
			flushProjectChanges(request.context)
			return request
		})
		await vi.waitFor(() => expect(told).toHaveLength(3), { timeout: 4_000 })
		expect(told.slice(1).map(t => t.change)).toEqual([undefined, undefined])

		// Boards that load before either number lands, between the two, and after both
		const boards = [await lastChange(prisma, projectId)]
		for (const [i, release] of [...held].reverse().entries()) {
			release()
			await vi.waitFor(async () => expect(await lastChange(prisma, projectId)).toBe(i + 2))
			boards.push(await lastChange(prisma, projectId))
		}
		await Promise.all(requests.map(({ settled }) => settled()))
		expect(boards).toEqual([1, 2, 3])
		await change(['after'])
		expect(told.at(-1)?.change).toEqual({ n: 4, stories: ['after'] })
		const heard = new HeardChanges()
		heard.hear({ n: 4, stories: ['after'] })
		const owed = boards.map(n => heard.owedBy({ lastChange: n }))
		expect(owed).toEqual(['everything', 'everything', { stories: ['after'], upTo: 4 }])
		await slow.client.$disconnect()
	})
})

describe('when the number can’t be raised', () => {
	it('still tells the boards, without a number or stories, so they reload in full', async () => {
		const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
		const broken = countingClient(test.db, async sql => {
			if (sql.includes('BoardChange')) throw new Error('D1 is away')
		})
		const { context, settled } = newRequest(broken.db)
		projectChanged(getPrisma({ context }), projectId, ['a'])
		flushProjectChanges(context)
		await settled()
		expect(told).toEqual([{ project: projectId, change: undefined }])
		expect(logged).toHaveBeenCalledWith(expect.stringContaining(projectId), expect.anything())
		logged.mockRestore()
		await broken.client.$disconnect()
	})
})
