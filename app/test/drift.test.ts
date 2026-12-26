// Browsers send these reports, so nothing in one is trusted: only the team can write to our log, a little, in words we chose
import type { AppLoadContext } from 'react-router'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { takesDriftReports } from '~/live/patching'
import { resetToolCallRateLimit } from '~/mcp/rateLimit'
import { action } from '~/routes/tracker.$projectId_.drift'
import { jsonToFormData } from '~/utils/deserialise'
import { sessionCookie, testContext } from './context'
import { createFarDb } from './far-db'

vi.mock(import('~/live/patching'), async original => ({ ...(await original()), takesDriftReports: vi.fn(() => true) }))

const REPORT = { fields: ['story.title', 'board.order'], changed: 2, extra: 0, missing: 1 }
const far = createFarDb()
const prisma = far.newClient()
let context: AppLoadContext
const cookies: Record<string, string> = {}
const logged = vi.spyOn(console, 'error')

beforeAll(async () => {
	context = testContext(far.db)
	for (const name of ['owner', 'viewer', 'stranger', ...Array.from({ length: 11 }, (_, i) => `member${i}`)]) {
		const person = await prisma.user.create({ data: { id: name, email: `${name}@example.com`, password: 'x' } })
		cookies[name] = await sessionCookie(context, person)
	}
	for (const [id, isPublic] of [
		['open', true],
		['private', false],
	] as const) {
		const members = Object.keys(cookies).filter(name => name !== 'stranger')
		await prisma.project.create({
			data: {
				id,
				name: id,
				userId: 'owner',
				isPublic,
				members: { create: members.map(userId => ({ userId, role: userId === 'owner' ? 'owner' : 'viewer' })) },
			},
		})
	}
})
beforeEach(() => {
	resetToolCallRateLimit()
	logged.mockReset()
	logged.mockImplementation(() => {})
})
afterEach(() => void vi.mocked(takesDriftReports).mockReturnValue(true))
afterAll(async () => {
	vi.restoreAllMocks()
	await prisma.$disconnect()
	far.close()
})

async function send(
	who: string | null,
	report: Record<string, unknown> = REPORT,
	{ projectId = 'open', size }: { projectId?: string; size?: string | null } = {},
): Promise<number> {
	const body = await new Response(jsonToFormData(report)).blob()
	const headers = new Headers({ 'Content-Type': body.type })
	if (who) headers.set('Cookie', cookies[who])
	if (size !== null) headers.set('Content-Length', size ?? String(body.size))
	const request = new Request(`http://localhost/tracker/${projectId}/drift`, { method: 'POST', headers, body })
	return (await action({ request, params: { projectId }, context })).status
}

describe('a report', () => {
	it('from the team is logged as an error, in field names and counts', async () => {
		expect(await send('owner')).toBe(204)
		expect(await send('viewer', { ...REPORT, fields: [] }, { projectId: 'private' })).toBe(204)
		expect(logged.mock.calls).toEqual([
			['Patched board was wrong (projectId=open): story.title, board.order; 2 changed, 0 extra, 1 missing'],
			['Patched board was wrong (projectId=private): stories; 2 changed, 0 extra, 1 missing'],
		])
	})

	it('from anyone else is refused as if there were nothing here', async () => {
		for (const projectId of ['open', 'private', 'no-such-board'])
			for (const who of ['stranger', null]) expect(await send(who, REPORT, { projectId })).toBe(404)
		expect(logged).not.toHaveBeenCalled()
	})

	it.each<[string, Record<string, unknown>]>([
		['a field we don’t know', { ...REPORT, fields: ['story.title\nERROR all is lost'] }],
		['anything more', { ...REPORT, title: 'What the story says' }],
		['words for a count', { ...REPORT, changed: 'many' }],
		['a count below nothing', { ...REPORT, missing: -1 }],
		['a count of no size', { ...REPORT, extra: 1e12 }],
		['more fields than there are', { ...REPORT, fields: Array.from({ length: 100 }, () => 'story.title') }],
		['nothing', {}],
	])('with %s is refused', async (_, report) => {
		expect(await send('owner', report)).toBe(400)
		expect(logged).not.toHaveBeenCalled()
	})

	it('too big, or of no stated size, is refused before it is read', async () => {
		expect(await send('owner', { ...REPORT, padding: 'x'.repeat(9_000) })).toBe(413)
		expect(await send('owner', REPORT, { size: null })).toBe(413)
		expect(await send('owner', REPORT, { size: 'lots' })).toBe(413)
	})

	it('is logged twice a minute for a person, and ten times for everyone', async () => {
		expect([await send('owner'), await send('owner'), await send('owner')]).toEqual([204, 204, 429])
		const others: number[] = []
		for (let i = 0; i < 11; i++) others.push(await send(`member${i}`))
		expect(others.filter(status => status === 204)).toHaveLength(8)
		expect(logged).toHaveBeenCalledTimes(10)
	})

	it('is not taken at all while boards aren’t patched', async () => {
		vi.mocked(takesDriftReports).mockReturnValue(false)
		expect(await send('owner')).toBe(404)
		expect(logged).not.toHaveBeenCalled()
	})
})
