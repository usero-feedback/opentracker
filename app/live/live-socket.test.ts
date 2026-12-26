import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { connectLive } from './live-socket'
import { CLOSE_REVOKED } from './messages'

class FakeSocket {
	static OPEN = 1
	static all: FakeSocket[] = []
	readyState = 0
	closed = false
	sent: string[] = []
	onopen: (() => void) | null = null
	onmessage: ((event: { data: unknown }) => void) | null = null
	onclose: ((event: { code: number }) => void) | null = null

	constructor() {
		FakeSocket.all.push(this)
	}
	open() {
		this.readyState = FakeSocket.OPEN
		this.onopen?.()
	}
	drop(code = 1006) {
		this.readyState = 3
		this.onclose?.({ code })
	}
	send(message: string) {
		this.sent.push(message)
	}
	close() {
		this.closed = true
	}
}

const latest = () => {
	const socket = FakeSocket.all.at(-1)
	if (!socket) throw new Error('No socket was opened')
	return socket
}

beforeEach(() => {
	FakeSocket.all = []
	vi.stubGlobal('WebSocket', FakeSocket)
	vi.useFakeTimers()
})
afterEach(() => {
	vi.unstubAllGlobals()
	vi.useRealTimers()
})

describe('connectLive', () => {
	it('reports changes, and nothing for the first open', () => {
		const onChanged = vi.fn()
		connectLive('ws://board/live', onChanged)
		latest().open()
		expect(onChanged).not.toHaveBeenCalled()
		latest().onmessage?.({ data: '{"type":"changed","at":1}' })
		expect(onChanged).toHaveBeenCalledTimes(1)
	})

	it('passes on what a change says of itself, and null for a gap nobody can describe', () => {
		const onChanged = vi.fn()
		connectLive('ws://board/live', onChanged)
		latest().open()
		latest().onmessage?.({ data: '{"type":"changed","at":1,"n":42,"stories":["a"]}' })
		latest().onmessage?.({ data: 'pong' })
		latest().drop()
		vi.advanceTimersByTime(30_000)
		latest().open()
		expect(onChanged.mock.calls).toEqual([[{ type: 'changed', at: 1, n: 42, stories: ['a'] }], [null]])
	})

	it('catches up on the first open when the board was loaded before it, once', () => {
		const onChanged = vi.fn()
		connectLive('ws://board/live', onChanged, { missed: true })
		expect(onChanged).not.toHaveBeenCalled()
		latest().open()
		expect(onChanged).toHaveBeenCalledTimes(1)
	})

	it('replaces a socket that still reports OPEN, then catches up once the new one opens', () => {
		const onChanged = vi.fn()
		const live = connectLive('ws://board/live', onChanged)
		const dead = latest()
		dead.open()

		live.replace()
		expect(dead.closed).toBe(true)
		dead.drop()
		expect(FakeSocket.all).toHaveLength(2)
		expect(onChanged).not.toHaveBeenCalled()

		latest().open()
		expect(onChanged).toHaveBeenCalledTimes(1)
		vi.advanceTimersByTime(60_000)
		expect(FakeSocket.all).toHaveLength(2)
	})

	it('replaces during the backoff without leaving the old retry behind', () => {
		const live = connectLive('ws://board/live', vi.fn())
		latest().drop()
		live.replace()
		expect(FakeSocket.all).toHaveLength(2)
		latest().open()
		vi.advanceTimersByTime(60_000)
		expect(FakeSocket.all).toHaveLength(2)
	})

	it('reconnects by itself after a drop, and at once when asked, but only when down', () => {
		const onChanged = vi.fn()
		const live = connectLive('ws://board/live', onChanged)
		latest().open()
		live.reconnectNow()
		expect(FakeSocket.all).toHaveLength(1)

		latest().drop()
		live.reconnectNow()
		expect(FakeSocket.all).toHaveLength(2)
		latest().drop()
		vi.advanceTimersByTime(30_000)
		expect(FakeSocket.all).toHaveLength(3)
		latest().open()
		expect(onChanged).toHaveBeenCalledTimes(1)
	})

	it('asks for one reload when it keeps being refused, as when access went while it was disconnected', () => {
		const onChanged = vi.fn()
		connectLive('ws://board/live', onChanged)
		latest().open()
		latest().drop()
		for (let tries = 1; tries <= 5; tries++) {
			vi.advanceTimersByTime(30_000)
			latest().drop()
			expect(onChanged).toHaveBeenCalledTimes(tries < 2 ? 0 : 1)
		}
	})

	it('reloads once when access is revoked and never connects again', () => {
		const onChanged = vi.fn()
		const live = connectLive('ws://board/live', onChanged)
		latest().open()
		latest().drop(CLOSE_REVOKED)
		expect(onChanged).toHaveBeenCalledTimes(1)
		live.replace()
		live.reconnectNow()
		vi.advanceTimersByTime(60_000)
		expect(FakeSocket.all).toHaveLength(1)
	})

	it('stays stopped', () => {
		const live = connectLive('ws://board/live', vi.fn())
		const socket = latest()
		live.stop()
		live.replace()
		vi.advanceTimersByTime(60_000)
		expect(socket.closed).toBe(true)
		expect(FakeSocket.all).toHaveLength(1)
	})
})
