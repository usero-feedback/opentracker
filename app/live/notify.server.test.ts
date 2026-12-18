import { describe, expect, it, vi } from 'vitest'
import {
	flushProjectChanges,
	notifyProject,
	notifyWritesThrough,
	projectChanged,
	revokeUser,
	revokeViewers,
	type LiveEnv,
} from './notify.server'

function fakeEnv(fail = false) {
	const stub = {
		changed: vi.fn(() => (fail ? Promise.reject(new Error('object down')) : Promise.resolve(1))),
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
		await notifyProject(env, 'p1')
		expect(env.BOARD_LIVE.get).toHaveBeenCalledWith('id:p1')
		expect(stub.changed).toHaveBeenCalledTimes(1)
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

describe('projectChanged', () => {
	it('collects every write of a request and notifies once per project after it, through waitUntil', async () => {
		const { env, stub } = fakeEnv()
		const waited: Promise<unknown>[] = []
		const changes = new Set<string>()
		const client = {}
		const otherClientSameRequest = {}
		notifyWritesThrough(client, changes)
		notifyWritesThrough(otherClientSameRequest, changes)

		projectChanged(client, 'from', 'to')
		projectChanged(client, 'from')
		projectChanged(otherClientSameRequest, 'to')
		expect(stub.changed).not.toHaveBeenCalled()

		flushProjectChanges(env, { waitUntil: promise => waited.push(promise) }, changes)
		await Promise.all(waited)
		expect(waited).toHaveLength(2)
		expect(stub.changed).toHaveBeenCalledTimes(2)
		expect(vi.mocked(env.BOARD_LIVE.get).mock.calls.map(([id]) => id)).toEqual(['id:from', 'id:to'])
		expect(changes.size).toBe(0)
	})

	it('does nothing for a client no request set up, like a test database', () => {
		expect(() => projectChanged({}, 'p1')).not.toThrow()
	})
})
