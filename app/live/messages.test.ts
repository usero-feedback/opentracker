import { describe, expect, it } from 'vitest'
import { parseLiveMessage, reconnectDelay } from './messages'

describe('parseLiveMessage', () => {
	it('reads a change and ignores anything else', () => {
		expect(parseLiveMessage('{"type":"changed","at":5}')).toEqual({ type: 'changed', at: 5 })
		expect(parseLiveMessage('pong')).toBeNull()
		expect(parseLiveMessage('{"type":"other"}')).toBeNull()
		expect(parseLiveMessage(new ArrayBuffer(2))).toBeNull()
	})
})

describe('reconnectDelay', () => {
	it('doubles from 1 s to a 30 s ceiling, jittered down to half', () => {
		expect(reconnectDelay(0, 1)).toBe(1_000)
		expect(reconnectDelay(0, 0)).toBe(500)
		expect(reconnectDelay(3, 1)).toBe(8_000)
		expect(reconnectDelay(10, 1)).toBe(30_000)
		expect(reconnectDelay(10, 0)).toBe(15_000)
	})
})
