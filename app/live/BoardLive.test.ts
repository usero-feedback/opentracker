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
let MAX_SOCKETS = 0

beforeAll(async () => {
	vi.stubGlobal('WebSocketRequestResponsePair', FakePair)
	const module = await import('./BoardLive')
	BoardLive = module.BoardLive
	MAX_SOCKETS = module.MAX_SOCKETS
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

	it('passes on which stories changed, and a bulk change without any', async () => {
		const socket = new FakeSocket({ access: 'owner' })
		const { live } = boardLive([socket])
		await live.changed({ n: 7, stories: ['a', 'b'] })
		await live.changed({ n: 8, stories: 'everything' })
		expect(socket.sent.map(parseLiveMessage)).toEqual([
			{ type: 'changed', at: expect.any(Number), n: 7, stories: ['a', 'b'] },
			{ type: 'changed', at: expect.any(Number), n: 8 },
		])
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

	it('closes only the public’s sockets when the board goes private', async () => {
		const owner = new FakeSocket({ access: 'owner', userId: 'u1' })
		const invitedViewer = new FakeSocket({ access: 'viewer', userId: 'u2' })
		const visitor = new FakeSocket({ access: 'public', userId: null })
		const unknown = new FakeSocket(null)
		const { live } = boardLive([owner, invitedViewer, visitor, unknown])

		expect(await live.revokeViewers()).toBe(2)
		expect(owner.closed).toBeNull()
		expect(invitedViewer.closed).toBeNull()
		expect(visitor.closed?.code).toBe(CLOSE_REVOKED)
		expect(unknown.closed?.code).toBe(CLOSE_REVOKED)
	})

	it('closes every socket of a removed member and nobody else’s', async () => {
		const removedTab = new FakeSocket({ access: 'member', userId: 'u2' })
		const removedOtherTab = new FakeSocket({ access: 'member', userId: 'u2' })
		const teammate = new FakeSocket({ access: 'member', userId: 'u3' })
		const visitor = new FakeSocket({ access: 'public', userId: null })
		const { live } = boardLive([removedTab, removedOtherTab, teammate, visitor])

		expect(await live.revokeUser('u2')).toBe(2)
		expect(removedTab.closed?.code).toBe(CLOSE_REVOKED)
		expect(removedOtherTab.closed?.code).toBe(CLOSE_REVOKED)
		expect(teammate.closed).toBeNull()
		expect(visitor.closed).toBeNull()
	})

	it('refuses a socket without an access level or an upgrade', async () => {
		const { live, state } = boardLive([])
		const upgrade = { Upgrade: 'websocket' }
		expect((await live.fetch(new Request('https://board-live/socket', { headers: upgrade }))).status).toBe(400)
		expect((await live.fetch(new Request('https://board-live/socket?access=admin', { headers: upgrade }))).status).toBe(400)
		expect((await live.fetch(new Request('https://board-live/socket?access=owner'))).status).toBe(426)
		expect(state.acceptWebSocket).not.toHaveBeenCalled()
	})

	it('refuses the public past the cap but still lets the team in', async () => {
		const visitors = Array.from({ length: MAX_SOCKETS }, () => new FakeSocket({ access: 'public' }))
		const { live, state } = boardLive(visitors)
		const upgrade = { Upgrade: 'websocket' }
		expect((await live.fetch(new Request('https://board-live/socket?access=public', { headers: upgrade }))).status).toBe(503)
		expect(state.acceptWebSocket).not.toHaveBeenCalled()
		vi.stubGlobal(
			'WebSocketPair',
			class {
				0 = new FakeSocket(null)
				1 = new FakeSocket(null)
			},
		)
		// Node's Response refuses a 101, which only workerd sends; the socket is accepted before that
		await live.fetch(new Request('https://board-live/socket?access=owner', { headers: upgrade })).catch(() => null)
		await live.fetch(new Request('https://board-live/socket?access=viewer&userId=u2', { headers: upgrade })).catch(() => null)
		expect(state.acceptWebSocket).toHaveBeenCalledTimes(2)
	})

	it('closes a socket that sends anything but a ping, and broadcasts nothing', async () => {
		const sender = new FakeSocket({ access: 'viewer' })
		const other = new FakeSocket({ access: 'viewer' })
		const { live } = boardLive([sender, other])

		await live.webSocketMessage(sender as unknown as WebSocket, LIVE_PING)
		expect(sender.closed).toBeNull()
		await live.webSocketMessage(sender as unknown as WebSocket, 'x'.repeat(10_000))
		expect(sender.closed?.code).toBe(1008)
		expect(other.sent).toEqual([])
		expect(other.closed).toBeNull()
	})
})
