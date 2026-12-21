import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { ReleaseDates } from './ReleaseDates'

const text = (projected: string | null, deadline: string | null) =>
	renderToStaticMarkup(<ReleaseDates projected={projected ? new Date(projected) : undefined} deadline={deadline} />)

describe('ReleaseDates', () => {
	it('says how late a release is against its deadline', () => {
		const html = text('2026-03-05', '2026-03-01')
		expect(html).toContain('5 Mar, 4 days late')
		expect(html).toContain('due 1 Mar')
	})

	it('compares nothing with a saved deadline that is no real date, and says why', () => {
		const html = text('2026-03-05', '2026-02-31')
		expect(html).toContain('>5 Mar<')
		expect(html).not.toContain('late')
		expect(html).not.toContain('3 Mar')
		expect(html).toContain('due 2026-02-31, not a real date')
	})
})
