import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { changedMessage, parseLiveMessage, reconnectDelay } from './messages'

describe('parseLiveMessage', () => {
	it('reads a change and ignores anything else', () => {
		expect(parseLiveMessage('{"type":"changed","at":5}')).toEqual({ type: 'changed', at: 5 })
		expect(parseLiveMessage('pong')).toBeNull()
		expect(parseLiveMessage('{"type":"other"}')).toBeNull()
		expect(parseLiveMessage(new ArrayBuffer(2))).toBeNull()
	})

	it('reads one it only half understands as a change to everything', () => {
		const odd = '{"type":"changed","at":5,"n":"six","stories":[1]}'
		expect(parseLiveMessage(odd)).toEqual({ type: 'changed', at: 5 })
	})
})

describe('changedMessage', () => {
	// What tabs opened before changes had numbers read a message with
	const OldMessage = z.object({ type: z.literal('changed'), at: z.number() })

	it.each([
		['named stories', { n: 42, stories: ['a', 'b'] }, { n: 42, stories: ['a', 'b'] }],
		['no story, only the labels', { n: 42, stories: [] }, { n: 42, stories: [] }],
		['a bulk change', { n: 43, stories: 'everything' as const }, { n: 43 }],
		['a change without a number', undefined, {}],
	])('says %s, and an old tab still reloads', (_, change, read) => {
		const message = changedMessage(change, 5)
		expect(parseLiveMessage(message)).toEqual({ type: 'changed', at: 5, ...read })
		expect(OldMessage.parse(JSON.parse(message))).toEqual({ type: 'changed', at: 5 })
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
