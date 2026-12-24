import { describe, expect, it } from 'vitest'
import { waitedText } from './waiting'

const HOUR = 60 * 60 * 1000

describe('waitedText', () => {
	const finished = new Date('2026-12-18T23:30:00Z')
	const after = (hours: number) => waitedText(finished, new Date(finished.getTime() + hours * HOUR))

	it('counts whole days from the first, and says nothing before', () => {
		expect([-1, 0, 23.9].map(after)).toEqual([null, null, null])
		expect([24, 47.9, 48, 6 * 24 + 5].map(after)).toEqual(['1 day', '1 day', '2 days', '6 days'])
	})

	it('is the same in every time zone', () => {
		const zone = process.env.TZ
		const texts = ['Pacific/Kiritimati', 'UTC', 'Pacific/Pago_Pago', 'Australia/Sydney'].map(tz => {
			process.env.TZ = tz
			return after(6 * 24 + 23)
		})
		if (zone === undefined) delete process.env.TZ
		else process.env.TZ = zone
		expect(new Set(texts)).toEqual(new Set(['6 days']))
	})
})
