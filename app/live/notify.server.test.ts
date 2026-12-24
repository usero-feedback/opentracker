import { describe, expect, it, vi } from 'vitest'
import { testContext } from '~/test/context'
import type { NumberedChange } from './messages'
import {
	notifyProject,
	notifyWritesThrough,
	projectChanged,
	projectDeletedLater,
	revokeUser,
	revokeViewers,
	type LiveChanges,
	type LiveEnv,
} from './notify.server'

function fakeEnv(fail = false) {
	const stub = {
		changed: vi.fn((_change?: NumberedChange) => (fail ? Promise.reject(new Error('object down')) : Promise.resolve(1))),
		revokeViewers: vi.fn(() => Promise.resolve(0)),
		revokeUser: vi.fn((_userId: string) => Promise.resolve(0)),
	}
	const env: LiveEnv<string> = {
		BOARD_LIVE: { idFromName: name => `id:${name}`, get: vi.fn(() => stub) },
	}
	return { env, stub }
}

describe('notifyProject', () => {
	it('pings the Durable Object named after the project', async () => {
		const { env, stub } = fakeEnv()
		await notifyProject(env, 'p1', { n: 3, stories: ['a'] })
		expect(env.BOARD_LIVE.get).toHaveBeenCalledWith('id:p1')
		expect(stub.changed.mock.calls).toEqual([[{ n: 3, stories: ['a'] }]])
	})

	it('swallows and logs a failed ping, so the write it follows never fails', async () => {
		const { env } = fakeEnv(true)
		const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
		await expect(notifyProject(env, 'p1')).resolves.toBeUndefined()
		expect(logged).toHaveBeenCalledWith(expect.stringContaining('projectId=p1'), expect.any(Error))
		logged.mockRestore()
	})

	it('revokes viewers on the same object', async () => {
		const { env, stub } = fakeEnv()
		await revokeViewers(env, 'p2')
		expect(env.BOARD_LIVE.get).toHaveBeenCalledWith('id:p2')
		expect(stub.revokeViewers).toHaveBeenCalledTimes(1)
	})

	it('revokes one removed member on the same object', async () => {
		const { env, stub } = fakeEnv()
		await revokeUser(env, 'p3', 'u1')
		expect(env.BOARD_LIVE.get).toHaveBeenCalledWith('id:p3')
		expect(stub.revokeUser).toHaveBeenCalledWith('u1')
	})
})

describe('projectDeletedLater', () => {
	it('tells the boards after the answer, without a number', async () => {
		const { env, stub } = fakeEnv()
		const later: Promise<unknown>[] = []
		const context = testContext(null)
		Object.assign(context.cloudflare, { env, ctx: { waitUntil: (work: Promise<unknown>) => void later.push(work) } })
		projectDeletedLater(context, 'p1')
		await Promise.all(later)
		expect(env.BOARD_LIVE.get).toHaveBeenCalledWith('id:p1')
		expect(stub.changed.mock.calls).toEqual([[undefined]])
	})
})

describe('projectChanged', () => {
	it('gathers what each write of a request names, by project', () => {
		const changes: LiveChanges = new Map()
		const client = {}
		const otherClientSameRequest = {}
		notifyWritesThrough(client, changes)
		notifyWritesThrough(otherClientSameRequest, changes)

		projectChanged(client, 'labels', [])
		projectChanged(client, 'from', ['a', 'b'])
		projectChanged(client, 'to', ['a'])
		projectChanged(otherClientSameRequest, 'from', ['b', 'c'])
		expect(changes).toEqual(
			new Map([
				['labels', new Set()],
				['from', new Set(['a', 'b', 'c'])],
				['to', new Set(['a'])],
			]),
		)
	})

	it('keeps everything as everything, whatever else is named before or after', () => {
		const changes: LiveChanges = new Map()
		const client = {}
		notifyWritesThrough(client, changes)
		projectChanged(client, 'p1', ['a'])
		projectChanged(client, 'p1', 'everything')
		projectChanged(client, 'p1', ['b'])
		expect(changes).toEqual(new Map([['p1', 'everything']]))
	})

	it('does nothing for a client no request set up, like a test database', () => {
		expect(() => projectChanged({}, 'p1', ['a'])).not.toThrow()
	})
})
