import { describe, expect, it } from 'vitest'
import { daysWaited, waitedText } from './waiting'

const HOUR = 60 * 60 * 1000

describe('daysWaited', () => {
	const finished = new Date('2026-12-18T23:30:00Z')
	const after = (hours: number) => daysWaited(finished, new Date(finished.getTime() + hours * HOUR))

	it('counts whole days from the first, and says nothing before, or when nobody knows', () => {
		expect([-1, 0, 23.9].map(after)).toEqual([null, null, null])
		expect([24, 47.9, 48, 6 * 24 + 5].map(after)).toEqual([1, 1, 2, 6])
		expect(daysWaited(null, new Date())).toBeNull()
	})

	it('is the same in every time zone', () => {
		const zone = process.env.TZ
		const days = ['Pacific/Kiritimati', 'UTC', 'Pacific/Pago_Pago', 'Australia/Sydney'].map(tz => {
			process.env.TZ = tz
			return after(6 * 24 + 23)
		})
		if (zone === undefined) delete process.env.TZ
		else process.env.TZ = zone
		expect(new Set(days)).toEqual(new Set([6]))
	})

	it('reads as words', () => {
		expect([1, 6].map(waitedText)).toEqual(['1 day', '6 days'])
	})
})
