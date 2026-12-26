// Browsers send these reports, so nothing in one is trusted: only the team can write to our log, a little, in words we chose
import type { AppLoadContext } from 'react-router'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { servesPatches } from '~/live/patching'
import { resetToolCallRateLimit } from '~/mcp/rateLimit'
import { action, loader } from '~/routes/tracker.$projectId_.drift'
import { jsonToFormData } from '~/utils/deserialise'
import { sendToSentry } from '~/utils/sentryUtils'
import { sessionCookie, testContext } from './context'
import { createFarDb } from './far-db'

vi.mock(import('~/live/patching'), async original => ({ ...(await original()), servesPatches: vi.fn(() => true) }))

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
	for (const id of ['open', 'private', ...Array.from({ length: 11 }, (_, i) => `project${i}`)]) {
		const isPublic = id === 'open'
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
afterEach(() => void vi.mocked(servesPatches).mockReturnValue(true))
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

const errors = (): Error[] => logged.mock.calls.map(([error]) => z.instanceof(Error).parse(error))

describe('a report', () => {
	it('from the team is logged as an error, in field names and counts', async () => {
		expect(await send('owner')).toBe(204)
		expect(await send('viewer', { ...REPORT, fields: [] }, { projectId: 'private' })).toBe(204)
		expect(errors().map(error => error.cause)).toEqual([
			'{"projectId":"open","fields":["board.order","story.title"],"changed":2,"extra":0,"missing":1}',
			'{"projectId":"private","fields":[],"changed":2,"extra":0,"missing":1}',
		])
	})

	it('is one and the same to Sentry, whatever it says, with the rest beside it', async () => {
		await send('owner')
		await send('viewer', { fields: ['board.labels'], changed: 9, extra: 9, missing: 9 }, { projectId: 'private' })
		const sent: string[] = []
		vi.stubGlobal('fetch', async (_: string, init: RequestInit) => {
			sent.push(String(init.body))
			return new Response('{}')
		})
		for (const error of errors()) await sendToSentry([error], 'https://key@sentry.io/1')
		vi.unstubAllGlobals()
		const Event = z.object({ message: z.string(), extra: z.object({ details: z.string() }) })
		const events = sent.map(body => Event.parse(JSON.parse(body)))
		expect(events.map(event => event.message)).toEqual(['A patched board was wrong', 'A patched board was wrong'])
		expect(events[1].extra.details).toContain('"projectId":"private","fields":["board.labels"],"changed":9')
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

	it('is logged twice a minute for a person, whatever the project', async () => {
		const sent = [await send('owner'), await send('owner', REPORT, { projectId: 'private' }), await send('owner')]
		expect(sent).toEqual([204, 204, 429])
	})

	it('is logged twice a minute for a project, however many send them, and takes nothing more from the others', async () => {
		const sent: number[] = []
		for (let i = 0; i < 11; i++) sent.push(await send(`member${i}`))
		expect(sent.filter(status => status === 204)).toHaveLength(2)
		expect(await send('owner', REPORT, { projectId: 'private' })).toBe(204)
	})

	it('is logged ten times a minute for everyone', async () => {
		const sent: number[] = []
		for (let i = 0; i < 11; i++) sent.push(await send(`member${i}`, REPORT, { projectId: `project${i}` }))
		expect(sent).toEqual([...Array<number>(10).fill(204), 429])
		expect(logged).toHaveBeenCalledTimes(10)
	})

	it('can only be sent: opening the address finds nothing, and logs nothing', () => {
		expect(loader().status).toBe(404)
		expect(logged).not.toHaveBeenCalled()
	})

	it('is not taken at all while boards aren’t patched', async () => {
		vi.mocked(servesPatches).mockReturnValue(false)
		expect(await send('owner')).toBe(404)
		expect(logged).not.toHaveBeenCalled()
	})
})
