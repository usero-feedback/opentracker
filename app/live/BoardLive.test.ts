import { beforeAll, describe, expect, it, vi } from 'vitest'
import { CLOSE_REVOKED, LIVE_PING, LIVE_PONG, parseLiveMessage } from './messages'

vi.mock('cloudflare:workers', () => ({
	DurableObject: class {
		constructor(
			protected ctx: unknown,
			protected env: unknown,
		) {}
	},
}))

class FakePair {
	constructor(
		readonly request: string,
		readonly response: string,
	) {}
}

class FakeSocket {
	sent: string[] = []
	closed: { code: number; reason: string } | null = null
	constructor(
		private attachment: unknown,
		private failSend = false,
	) {}
	send(message: string) {
		if (this.failSend) throw new Error('socket gone')
		this.sent.push(message)
	}
	close(code: number, reason: string) {
		this.closed = { code, reason }
	}
	deserializeAttachment() {
		return this.attachment
	}
	serializeAttachment(value: unknown) {
		this.attachment = value
	}
}

function fakeState(sockets: FakeSocket[]) {
	return {
		autoResponse: null as FakePair | null,
		setWebSocketAutoResponse(pair: FakePair) {
			this.autoResponse = pair
		},
		getWebSockets: () => sockets,
		acceptWebSocket: vi.fn(),
	}
}

let BoardLive: typeof import('./BoardLive').BoardLive

beforeAll(async () => {
	vi.stubGlobal('WebSocketRequestResponsePair', FakePair)
	BoardLive = (await import('./BoardLive')).BoardLive
})

// The class only touches what fakeState provides
function boardLive(sockets: FakeSocket[]) {
	const state = fakeState(sockets)
	return { live: new BoardLive(state as unknown as DurableObjectState, {} as Env), state }
}

describe('BoardLive', () => {
	it('answers pings without waking up', () => {
		const { state } = boardLive([])
		expect(state.autoResponse).toEqual(new FakePair(LIVE_PING, LIVE_PONG))
	})

	it('tells every open board that the project changed', async () => {
		const owner = new FakeSocket({ access: 'owner' })
		const viewer = new FakeSocket({ access: 'viewer' })
		const { live } = boardLive([owner, viewer])

		expect(await live.changed()).toBe(2)
		for (const socket of [owner, viewer]) {
			expect(socket.sent).toHaveLength(1)
			expect(parseLiveMessage(socket.sent[0])).toEqual({ type: 'changed', at: expect.any(Number) })
		}
	})

	it('keeps going past a socket that fails to send', async () => {
		const broken = new FakeSocket({ access: 'owner' }, true)
		const fine = new FakeSocket({ access: 'viewer' })
		const { live } = boardLive([broken, fine])
		vi.spyOn(console, 'error').mockImplementation(() => {})

		expect(await live.changed()).toBe(1)
		expect(fine.sent).toHaveLength(1)
	})

	it('sends nothing when no board is open', async () => {
		expect(await boardLive([]).live.changed()).toBe(0)
	})

	it('closes only viewer sockets when the board goes private', async () => {
		const owner = new FakeSocket({ access: 'owner' })
		const viewer = new FakeSocket({ access: 'viewer' })
		const unknown = new FakeSocket(null)
		const { live } = boardLive([owner, viewer, unknown])

		expect(await live.revokeViewers()).toBe(2)
		expect(owner.closed).toBeNull()
		expect(viewer.closed?.code).toBe(CLOSE_REVOKED)
		expect(unknown.closed?.code).toBe(CLOSE_REVOKED)
	})

	it('refuses a socket without an access level or an upgrade', async () => {
		const { live, state } = boardLive([])
		const upgrade = { Upgrade: 'websocket' }
		expect((await live.fetch(new Request('https://board-live/socket', { headers: upgrade }))).status).toBe(400)
		expect((await live.fetch(new Request('https://board-live/socket?access=admin', { headers: upgrade }))).status).toBe(400)
		expect((await live.fetch(new Request('https://board-live/socket?access=owner'))).status).toBe(426)
		expect(state.acceptWebSocket).not.toHaveBeenCalled()
	})
})
