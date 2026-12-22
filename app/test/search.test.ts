import type { PrismaClient } from '@prisma/client'
import type { AppLoadContext } from 'react-router'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { resetToolCallRateLimit } from '~/mcp/rateLimit'
import { listStories } from '~/mcp/tools/listStories'
import type { McpContext } from '~/mcp/types'
import { loader as restStories } from '~/routes/api.projects.$projectId.stories'
import { loader as searchLoader, shouldRevalidate } from '~/routes/tracker.$projectId_.search'
import { apiKeyStorageFields } from '~/utils/api-auth.server'
import { likePatterns, searchStories, startsWord, TOO_MUCH } from '~/utils/story-search.server'
import { createTrackerDb } from '~/utils/tracker-db.server'
import { sessionCookie, testContext } from './context'
import { countingClient, createTestDb } from './d1'
import { errorOf, mcpContext, okOf, runTool } from './mcp'

// The AWS SDK doesn't load under vitest; email is unconfigured here anyway
vi.mock('@aws-sdk/client-ses', () => ({ SESClient: class {}, SendEmailCommand: class {} }))

type User = { id: string; email: string }

let prisma: PrismaClient
let test: Awaited<ReturnType<typeof createTestDb>>
let context: AppLoadContext
let agent: McpContext
let apiKey = ''
let projectId = ''
const users: Record<'ana' | 'rob' | 'gone' | 'stranger', User> = {
	ana: { id: '', email: 'ana.lopez@example.com' },
	rob: { id: '', email: 'rob@example.com' },
	gone: { id: '', email: 'susan.gone@secretcorp.com' },
	stranger: { id: '', email: 'stranger@example.com' },
}
const LONG_PHRASE = 'the customer sees an empty page after paying twice with the same cheque'

const day = (n: number) => new Date(Date.UTC(2026, 0, n))

beforeAll(async () => {
	test = await createTestDb()
	prisma = test.prisma
	context = testContext(test.db)
	for (const user of Object.values(users)) {
		user.id = (await prisma.user.create({ data: { email: user.email, password: 'x' } })).id
	}
	const { ana, rob, gone } = users
	agent = await mcpContext(prisma, ana)
	apiKey = `lt_${crypto.randomUUID()}`
	await prisma.apiKey.create({ data: { userId: ana.id, name: 'rest', ...(await apiKeyStorageFields(apiKey)) } })

	const project = await prisma.project.create({
		data: {
			name: 'Searched',
			userId: ana.id,
			isPublic: true,
			pivotalIdsFrom: null,
			members: {
				create: [
					{ userId: ana.id, role: 'owner' },
					{ userId: rob.id, role: 'member' },
				],
			},
		},
	})
	projectId = project.id
	const label = async (name: string, into = projectId) => (await prisma.label.create({ data: { projectId: into, name } })).id
	const [billing, ui, build, later] = [
		await label('billing v2'),
		await label('UI kit'),
		await label('build'),
		await label('later'),
	]
	await prisma.epic.create({ data: { projectId, labelId: billing, position: 1 } })

	const story = (number: number, title: string, state: string, more: Record<string, unknown> = {}, labels: string[] = []) =>
		prisma.story.create({
			data: {
				projectId,
				number,
				title,
				state,
				type: 'feature',
				position: number,
				acceptedAt: state === 'accepted' ? day(number) : null,
				...more,
				labels: { create: labels.map(labelId => ({ labelId })) },
			},
		})
	const owned = (...people: User[]) => ({ owners: { create: people.map(p => ({ userId: p.id })) } })
	const said = (content: string, by = rob) => ({ comments: { create: [{ content, authorId: by.id }] } })

	await story(1, 'Take card payments', 'unscheduled', { description: 'With Stripe' }, [billing, later])
	await story(2, 'Send invoices', 'unstarted', { type: 'chore', ...said('Needs card payments first, they say_so') }, [billing])
	await story(3, 'Fix rounding', 'started', { type: 'bug', requestedById: rob.id, ...owned(ana) }, [ui])
	await story(4, 'Card design', 'rejected', { position: 1, blockedReason: 'No logo', ...owned(rob, ana) }, [ui, build])
	await story(5, 'Old card form', 'accepted', { pivotalId: '187000101', requestedById: gone.id, ...owned(gone) }, [billing])
	await story(6, 'Card reader', 'accepted', { ...owned(rob) })
	await story(7, '50% off snake_case', 'unscheduled', { description: LONG_PHRASE })
	await story(8, '500 users', 'unscheduled', { description: 'Привет, мир. École. 日本語の請求書' })

	// Another project's, which nothing here may ever show
	const other = await prisma.project.create({ data: { name: 'Other', userId: users.stranger.id } })
	await prisma.story.create({
		data: {
			projectId: other.id,
			number: 1,
			title: 'Card elsewhere',
			type: 'feature',
			state: 'started',
			pivotalId: '187000101',
			comments: { create: [{ content: 'zebra' }] },
			labels: { create: [{ labelId: await label('billing', other.id) }] },
		},
	})

	// An old title, which only the story's history has
	const db = createTrackerDb(prisma, projectId, { actor: { userId: ana.id, keyId: null, label: 'ana' } })
	const renamed = await prisma.story.findFirstOrThrow({ where: { projectId, number: 8 } })
	await db.updateStory(renamed.id, { title: 'Codename platypus' })
	await db.updateStory(renamed.id, { title: '500 users' })
})

afterAll(async () => {
	await prisma.$disconnect()
	await test.dispose()
})

beforeEach(() => resetToolCallRateLimit())

const Found = z.object({
	query: z.string(),
	rows: z.array(z.object({ id: z.string(), number: z.number(), title: z.string(), state: z.string() })),
	total: z.number(),
	named: z.array(z.string()),
	acceptedToo: z.number(),
})

/** What the board's search box gets back. */
async function ask(query: string, user: User | null = users.ana, project = projectId) {
	const headers = user ? { Cookie: await sessionCookie(context, user) } : undefined
	const request = new Request(`http://localhost/tracker/${project}/search?${new URLSearchParams({ q: query })}`, { headers })
	return searchLoader({ request, params: { projectId: project }, context })
}
const board = async (query: string, user: User | null = users.ana) => Found.parse(await ask(query, user))
const numbers = async (query: string, user: User | null = users.ana) => (await board(query, user)).rows.map(r => r.number)

describe('what a search finds', () => {
	it.each<[string, number[]]>([
		// Titles, descriptions and comments, in board order: work under way, the backlog, the Icebox
		['card', [4, 2, 1]],
		['CARD', [4, 2, 1]],
		['card payments', [2, 1]],
		['"card payments"', [2, 1]],
		['"payments card"', []],
		['card -payments', [4]],
		['card -"payments first"', [4, 1]],
		['stripe', [1]],
		['name:card', [4, 1]],
		// Label names too, whoever is looking, and inside words as in the rest of the text
		['billing', [2, 1]],
		['"UI kit"', [4, 3]],
		['uil', [4]],
		['design billing', []],
		['billing payments', [2, 1]],
		['card -billing', [4]],
		['name:billing', []],
		['name:billing -label:later', []],
		['label:billing', [2, 1]],
		// The start of a word: not "build", and any case
		['label:ui', [4, 3]],
		['label:kit', [4, 3]],
		['label:"billing v2" -label:later', [2]],
		['label:nothing', []],
		['epic:billing', [2, 1]],
		['epic:ui', []],
		['has:epic', [2, 1]],
		['no:label', [7, 8]],
		['label:""', [7, 8]],
		['-has:labels type:feature', [7, 8]],
		['state:started', [3]],
		['state:started,rejected', [4, 3]],
		['-state:unscheduled', [4, 3, 2]],
		['type:bug,chore', [3, 2]],
		['is:blocked', [4]],
		['no:blockers state:rejected,started', [3]],
		['has:comments', [2]],
		['owner:rob', [4]],
		['owner:lopez', [4, 3]],
		['owner:AL', [4, 3]],
		['owned_by:"Ana Lopez"', [4, 3]],
		['owner:ana.lopez@example.com', [4, 3]],
		['owner:nobody', []],
		['owner:example', []],
		['owner:me', [4, 3]],
		['owner:me -owner:rob', [3]],
		['no:owner state:unstarted', [2]],
		['requester:rob', [3]],
		// Stories nobody asked for stay in
		['-requester:rob state:started,rejected', [4]],
		['requester:""  state:rejected', [4]],
		['mywork:', [4, 3]],
		['mywork:me', [4, 3]],
		['MyWork:rob', [4]],
		['id:3,1', [3, 1]],
		['type:bug OR label:later', [3, 1]],
		['(type:bug OR type:chore) -label:ui', [2]],
		['-(label:ui OR label:billing)', [7, 8]],
		['sprint:4', []],
	])('%s', async (query, found) => expect(await numbers(query)).toEqual(found))

	it('answers for this project only', async () => {
		expect(await numbers('zebra')).toEqual([])
		expect(await numbers('elsewhere includedone:true')).toEqual([])
	})
})

describe('accepted stories', () => {
	it('come only when asked for, newest first after the rest, and are counted when not', async () => {
		expect(await board('card')).toMatchObject({ total: 3, acceptedToo: 2 })
		expect(await numbers('card includedone:true')).toEqual([4, 2, 1, 6, 5])
		expect(await board('card includedone:true')).toMatchObject({ total: 5, acceptedToo: 0 })
		expect(await numbers('card state:accepted')).toEqual([6, 5])
		expect(await numbers('includedone:true')).toEqual([4, 3, 2, 1, 7, 8, 6, 5])
		// Nothing accepted could match these
		expect((await board('state:started')).acceptedToo).toBe(0)
		expect((await board('mywork:rob')).acceptedToo).toBe(0)
		expect((await board('owner:rob')).acceptedToo).toBe(1)
	})

	it('finds what someone who left the project owned and asked for', async () => {
		expect(await numbers('owner:susan includedone:true')).toEqual([5])
		expect(await numbers('requester:SG state:accepted')).toEqual([5])
	})
})

describe('a search by id', () => {
	it('leads with the board number, then the Pivotal id, accepted or not, then text', async () => {
		const found = await board('187000101')
		expect(found.rows.map(r => r.number)).toEqual([5])
		expect(found.named).toEqual([found.rows[0].id])
		expect(await numbers('#5')).toEqual([5])
		// #5 is accepted; "50%" and "500 users" hold a 5
		expect(await numbers('5')).toEqual([5, 7, 8])
		expect(await numbers('id:187000101')).toEqual([5])
		expect(await board('id:187000101,1')).toMatchObject({ total: 2, acceptedToo: 0 })
		expect(await numbers('id:187000101 OR label:billing')).toEqual([2, 1, 5])
		expect(await numbers('-id:3 state:started,rejected')).toEqual([4])
		expect(await numbers('id:99999999999999999999')).toEqual([])
	})
})

describe('odd input', () => {
	it.each<[string, number[]]>([
		// Alone these would match every story
		['%', []],
		['_', []],
		['"%"', []],
		['-', []],
		['"', []],
		// Not "500 users" or "snake case": % and _ are themselves
		['50%', [7]],
		['-50% name:users', [8]],
		['name:50%', [7]],
		['50% OR label:later', [1, 7]],
		['snake_case -500_users', [7]],
		['say_so', [2]],
		['50% off', [7]],
		// % stands for one character, not any text
		['50%case', []],
		['snake_case', [7]],
		['"card pay', [2, 1]],
		// D1 refuses a LIKE pattern this long
		[`"${LONG_PHRASE}"`, [7]],
		[`"${LONG_PHRASE.replace('empty', 'blank')}"`, []],
		[`"${LONG_PHRASE}s"`, []],
		// LIKE ignores case in ASCII only
		['привет', [8]],
		['ПРИВЕТ', [8]],
		['école', [8]],
		['日本語の請求', [8]],
		['😀', []],
		["'; DROP TABLE Story; --", []],
	])('%s', async (query, found) => expect(await numbers(query)).toEqual(found))

	it('says a search for too much is too much, however it is written', async () => {
		const tooMuch = [
			'a b c d e f g h i j k l m n o p q r s t u v w x y z a1 b1 c1',
			// Too long to even check its %
			`"${'ж'.repeat(400)}%"`,
			`name:${'ж'.repeat(400)}%`,
			`id:${Array.from({ length: 60 }, (_, i) => i).join(',')}`,
			'a OR b OR c OR d OR e OR f OR g OR h OR i',
			'-a -b -c -d -e -f -g -h -i',
			'card -(a b c d e f g h i)',
			// An id nobody has is still a condition
			'id:9 '.repeat(100).trim(),
			'-(id:1 '.repeat(60).trim(),
			// Few values, but nested deeper than Prisma or D1 goes
			'-(has:owner '.repeat(41).trim(),
			'(id:1 OR (id:1 '.repeat(30).trim(),
			`${'('.repeat(40)}${'a OR (b '.repeat(40)}`.trim(),
		]
		for (const query of tooMuch) expect(await ask(query), query.slice(0, 40)).toEqual({ query, error: TOO_MUCH })
		// The most one search can hold still runs
		expect(await numbers('zq OR zw OR zx OR zv OR zk OR zj OR zy OR stripe')).toEqual([1])
		expect(await numbers(Array.from({ length: 70 }, () => 'name:card').join(' '))).toEqual([4, 1])
		expect(await numbers('card '.repeat(24).trim())).toEqual([4, 2, 1])
		expect((await board('x'.repeat(5000))).rows).toEqual([])
	})

	it('answers a pile of brackets, and half an emoji', async () => {
		expect(await numbers(`${'-('.repeat(90)}stripe`)).toEqual([1])
		expect(await numbers('stripe \ud83d')).toEqual([1])
	})

	it('counts every story an id list names, which can be several an id', async () => {
		const { id } = await prisma.project.create({ data: { name: 'Shared ids', userId: users.ana.id, pivotalIdsFrom: null } })
		for (let i = 1; i <= 60; i++) {
			const state = i % 2 ? 'accepted' : 'started'
			await prisma.story.create({
				data: { projectId: id, number: 100 + i, title: 'T', type: 'bug', state, pivotalId: String(1 + (i % 4)) },
			})
		}
		const find = (query: string) => searchStories(prisma, id, query, { access: 'owner', userId: users.ana.id }, { limit: 50 })
		expect(await find('id:1')).toMatchObject({ ok: true, total: 15 })
		expect(await find('id:1,2')).toMatchObject({ ok: true, total: 30 })
		expect(await find('id:1,2,3,4')).toEqual({ ok: false, error: TOO_MUCH })
	})

	it('cuts patterns to 48 bytes, never through a character', () => {
		for (const text of [LONG_PHRASE, 'я'.repeat(100), '😀'.repeat(50), 'a'.repeat(500)]) {
			for (const piece of likePatterns(text).flat()) {
				expect(new TextEncoder().encode(piece).length).toBeLessThanOrEqual(48)
				expect(text.toLowerCase()).toContain(piece.toLowerCase())
			}
		}
	})

	it('matches the start of a word in names, or anywhere in scripts without spaces', () => {
		expect(startsWord('UI kit', 'ui')).toBe(true)
		expect(startsWord('build', 'ui')).toBe(false)
		expect(startsWord('needs-design', 'design')).toBe(true)
		expect(startsWord('日本語請求', '請求')).toBe(true)
		expect(startsWord('ребилд', 'билд')).toBe(false)
	})
})

describe('visitors to a public board', () => {
	it('search what they can read', async () => {
		for (const visitor of [null, users.stranger]) {
			expect(await numbers('card', visitor)).toEqual([4, 2, 1])
			expect(await numbers('"needs card"', visitor)).toEqual([2])
			expect(await numbers('label:ui is:blocked', visitor)).toEqual([4])
			expect(await numbers('billing', visitor)).toEqual([2, 1])
			expect(await numbers('say_so', visitor)).toEqual([2])
			expect(await numbers('187000101', visitor)).toEqual([5])
		}
	})

	it('find owners by the initials on the cards, and nothing by who they are', async () => {
		for (const visitor of [null, users.stranger]) {
			expect(await numbers('owner:AL', visitor)).toEqual([4, 3])
			expect(await numbers('owner:SG includedone:true', visitor)).toEqual([5])
			for (const name of ['ana', 'lopez', '"ana lopez"', users.ana.email, users.ana.id, 'rob', 'susan', 'me']) {
				expect(await numbers(`owner:${name} includedone:true`, visitor), name).toEqual([])
				expect(await numbers(`mywork:${name}`, visitor), name).toEqual([])
			}
		}
	})

	it('are visitors after leaving the project, even to stories they still own', async () => {
		expect(await numbers('owner:me includedone:true', users.gone)).toEqual([])
		expect(await numbers('owner:susan includedone:true', users.gone)).toEqual([])
	})

	it('can’t tell from a search that is too much how many hidden requesters share some initials', async () => {
		const { id } = await prisma.project.create({
			data: { name: 'Asked', userId: users.ana.id, isPublic: true, pivotalIdsFrom: null },
		})
		for (let i = 1; i <= 6; i++) {
			const asker = await prisma.user.create({ data: { email: `zoe.quinn${i}@example.com`, password: 'x' } })
			await prisma.story.create({
				data: { projectId: id, number: i, title: 'T', type: 'bug', state: 'started', requestedById: asker.id },
			})
		}
		const repeated = (initials: string) =>
			searchStories(prisma, id, `owner:${initials} `.repeat(30), { access: 'public', userId: null }, { limit: 5 })
		expect(await repeated('ZQ')).toEqual(await repeated('XX'))
	})

	it('get one answer about who asked for a story, whatever the truth is', async () => {
		const everything = await numbers('includedone:true', null)
		for (const name of ['rob', 'RO', users.rob.email, users.rob.id, 'nobody', 'me', '""']) {
			expect(await numbers(`requester:${name} includedone:true`, null), name).toEqual(name === '""' ? everything : [])
			expect(await numbers(`-requester:${name} includedone:true`, null), name).toEqual(name === '""' ? [] : everything)
		}
		expect(await numbers('has:requester includedone:true', null)).toEqual([])
	})

	it('never match an email, a comment’s author or an old title', async () => {
		for (const who of [null, users.stranger, users.ana]) {
			for (const query of ['example.com', 'secretcorp', 'lopez', 'susan', 'platypus', users.rob.id]) {
				expect(await board(`${query} includedone:true`, who), query).toMatchObject({ rows: [], total: 0 })
				expect(await board(query, who), query).toMatchObject({ rows: [], total: 0, acceptedToo: 0 })
			}
		}
	})

	it('get rows with nothing the board hides', async () => {
		const answer = JSON.stringify(await board('includedone:true', null))
		for (const secret of ['example.com', 'secretcorp', users.ana.id, users.rob.id, users.gone.id])
			expect(answer).not.toContain(secret)
	})
})

describe('who may search', () => {
	const status = async (user: User | null, project: string) =>
		ask('card', user, project).then(
			() => 200,
			(thrown: unknown) => (thrown instanceof Response ? thrown.status : 500),
		)

	it('needs the board to be public or yours, and a missing one looks the same', async () => {
		const secret = await prisma.project.create({ data: { name: 'Secret', userId: users.ana.id } })
		await prisma.projectMember.create({ data: { projectId: secret.id, userId: users.ana.id, role: 'viewer' } })
		expect(await status(users.ana, secret.id)).toBe(200)
		for (const user of [users.stranger, null]) {
			expect(await status(user, secret.id)).toBe(404)
			expect(await status(user, 'missing')).toBe(404)
		}
	})

	it('is limited per person, since one search can read the whole project', async () => {
		for (let i = 0; i < 60; i++) await ask('card', null)
		expect(await ask('card', null)).toMatchObject({ query: 'card', error: expect.stringMatching(/^Too many searches/) })
		expect(await numbers('card')).toEqual([4, 2, 1])
	})

	it('is not repeated by every board reload', () => expect(shouldRevalidate()).toBe(false))
})

describe('MCP and REST', () => {
	const Listed = z.object({
		stories: z.array(z.object({ number: z.number() })),
		totalCount: z.number(),
		hasMore: z.boolean(),
		nextOffset: z.number().nullable(),
		acceptedNotShown: z.number().optional(),
	})
	const mcp = async (args: Record<string, unknown>) =>
		Listed.parse(okOf(await runTool(listStories, { projectId, ...args }, agent)))
	const rest = async (params: Record<string, string>) => {
		const headers = { Authorization: `Bearer ${apiKey}` }
		const request = new Request(`http://localhost/api/x?${new URLSearchParams(params)}`, { headers })
		return z.object({ data: Listed }).parse(await restStories({ request, params: { projectId }, context })).data
	}
	const listed = (page: z.infer<typeof Listed>) => page.stories.map(s => s.number)

	it.each([
		'card',
		'card includedone:true',
		'label:billing -state:started',
		'owner:me',
		'mywork:rob',
		'requester:rob',
		'187000101',
		'5',
		'(type:bug OR type:chore) no:epic',
		'includedone:true',
		'-',
		'%',
		'sprint:4',
		'billing',
		'50% includedone:true',
	])('find what the board finds: %s', async query => {
		const { rows, total, acceptedToo } = await board(query)
		for (const page of [await mcp({ query }), await rest({ query })]) {
			expect(listed(page)).toEqual(rows.map(r => r.number))
			expect(page).toMatchObject({ totalCount: total, acceptedNotShown: acceptedToo, hasMore: false })
		}
	})

	it('combine a query with the other filters', async () => {
		expect(listed(await mcp({ query: 'card', type: 'chore' }))).toEqual([2])
		expect(listed(await mcp({ query: 'card', label: 'billing v2' }))).toEqual([2, 1])
		expect(listed(await mcp({ query: 'card', owner: 'rob@example.com' }))).toEqual([4])
		expect(listed(await mcp({ query: 'card', search: 'invoices' }))).toEqual([2])
		expect(listed(await mcp({ query: 'label:billing', search: '#1' }))).toEqual([1])
		expect(listed(await mcp({ query: 'card', state: 'rejected' }))).toEqual([4])
		expect(await mcp({ query: 'card', state: 'accepted' })).toMatchObject({ totalCount: 2, acceptedNotShown: 0 })
		expect(listed(await rest({ query: 'card', state: 'accepted' }))).toEqual([6, 5])
	})

	it('page through open and accepted stories without a gap or a repeat', async () => {
		for (const query of ['includedone:true', '5 includedone:true']) {
			const all = listed(await mcp({ query }))
			for (const limit of [1, 2, 3, 5, 7]) {
				const paged: number[] = []
				for (let offset: number | null = 0; offset !== null; ) {
					const page = await mcp({ query, limit, offset })
					paged.push(...listed(page))
					expect(page.totalCount).toBe(all.length)
					offset = page.nextOffset
				}
				expect(paged, `${query} by ${limit}`).toEqual(all)
			}
		}
	})

	it('count a person’s REST searches across all their keys, and nothing else they read', async () => {
		const second = `lt_${crypto.randomUUID()}`
		await prisma.apiKey.create({ data: { userId: users.ana.id, name: 'second', ...(await apiKeyStorageFields(second)) } })
		const get = async (key: string, params: Record<string, string>) => {
			const request = new Request(`http://localhost/api/x?${new URLSearchParams(params)}`, {
				headers: { Authorization: `Bearer ${key}` },
			})
			return restStories({ request, params: { projectId }, context }).then(
				() => 200,
				(thrown: unknown) => (thrown instanceof Response ? thrown.status : 500),
			)
		}
		for (let i = 0; i < 60; i++)
			expect([await get(apiKey, { query: 'card' }), await get(second, { search: 'card' })]).toEqual([200, 200])
		for (const key of [apiKey, second]) {
			expect(await get(key, { query: 'card' })).toBe(429)
			expect(await get(key, { search: 'card' })).toBe(429)
			expect(await get(key, { type: 'bug' })).toBe(200)
		}
	}, 30_000)

	it('refuse too much with a reason, and leave a plain list as it was', async () => {
		const query = 'a '.repeat(40).trim()
		expect(errorOf(await runTool(listStories, { projectId, query }, agent))).toBe(TOO_MUCH)
		expect((await mcp({})).acceptedNotShown).toBeUndefined()
	})

	it('take a % or _ in `search` as itself', async () => {
		for (const search of ['50%', 'snake_case', 'off SNAKE_']) {
			expect(listed(await mcp({ search })), search).toEqual([7])
			expect(listed(await rest({ search })), search).toEqual([7])
			expect(listed(await mcp({ search, query: 'type:feature' })), search).toEqual([7])
		}
		for (const search of ['50_', 'snake%case', 'card_payments', 'c_rd']) {
			expect(listed(await mcp({ search })), search).toEqual([])
			expect(listed(await rest({ search })), search).toEqual([])
		}
		// Said in a comment, which this doesn't look at
		expect(listed(await mcp({ search: 'say_so' }))).toEqual([])
	})

	it('no longer fail on a search longer than D1 takes in one pattern', async () => {
		expect(listed(await mcp({ search: LONG_PHRASE }))).toEqual([7])
		expect(listed(await mcp({ search: '請'.repeat(200) }))).toEqual([])
		expect(errorOf(await runTool(listStories, { projectId, search: 'я'.repeat(200) }, agent))).toBe(TOO_MUCH)
	})
})

describe('a project of 20,000 stories', () => {
	it('is searched whole, in a few statements, and answers with one page', async () => {
		const big = await prisma.project.create({ data: { name: 'Big', userId: users.ana.id, pivotalIdsFrom: null } })
		const upTo = 'WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 20000)'
		await test.db.batch([
			test.db
				.prepare(
					`INSERT INTO Story (id, number, projectId, title, description, type, state, position, acceptedAt, updatedAt)
					${upTo} SELECT 'big' || i, i, ?1, 'Story number ' || i, hex(randomblob(1000)) || iif(i % 5000 = 0, ' platypus', ''),
					'feature', iif(i <= 19000, 'accepted', iif(i % 2, 'unstarted', 'unscheduled')), i, iif(i <= 19000, i, NULL), 0 FROM n`,
				)
				.bind(big.id),
			test.db.prepare(
				`INSERT INTO Comment (id, storyId, content, updatedAt)
				${upTo} SELECT 'bigc' || i, 'big' || i, hex(randomblob(150)) || iif(i IN (3, 19500), ' wombat', ''), 0 FROM n`,
			),
		])
		const { client, count, reset } = countingClient(test.db)
		const find = async (query: string) => {
			reset()
			const found = await searchStories(client, big.id, query, { access: 'owner', userId: users.ana.id }, { limit: 200 })
			expect(count(), query).toBeLessThanOrEqual(7)
			if (!found.ok) throw new Error(found.error)
			return { numbers: found.rows.map(r => r.number), total: found.total, acceptedToo: found.acceptedToo }
		}
		try {
			expect(await find('platypus')).toEqual({ numbers: [20000], total: 1, acceptedToo: 3 })
			expect(await find('platypus includedone:true')).toEqual({ numbers: [20000, 15000, 10000, 5000], total: 4, acceptedToo: 0 })
			expect(await find('wombat')).toEqual({ numbers: [19500], total: 1, acceptedToo: 1 })
			// A _ is itself while few stories could match, and any character when many could
			expect(await find('number_19500')).toEqual({ numbers: [], total: 0, acceptedToo: 0 })
			expect((await find('number_1950')).total).toBe(0)
			expect((await find('number_2')).total).toBe(1)
			expect((await find('number_19')).total).toBeGreaterThan(900)
			const everything = await find('story includedone:true')
			expect(everything).toMatchObject({ total: 20000 })
			expect(everything.numbers).toHaveLength(200)
			expect(everything.numbers.slice(0, 2)).toEqual([19001, 19003])
		} finally {
			await client.$disconnect()
		}
	}, 60_000)
})

describe('a project with more matching labels than one statement can name', () => {
	it('finds their stories by the label name', async () => {
		const { id } = await prisma.project.create({ data: { name: 'Labels', userId: users.ana.id, pivotalIdsFrom: null } })
		for (let i = 1; i <= 120; i++) {
			const name = i <= 110 ? `sprint ${i}` : `other ${i}`
			await prisma.story.create({
				data: {
					projectId: id,
					number: i,
					title: `T_${i}`,
					type: 'bug',
					state: 'unscheduled',
					position: i,
					labels: { create: [{ label: { create: { projectId: id, name } } }] },
				},
			})
		}
		const who = { access: 'owner', userId: users.ana.id } as const
		expect(await searchStories(prisma, id, 'sprint', who, { limit: 5 })).toMatchObject({ ok: true, total: 110 })
		// More stories with a real _ than one statement can name
		expect(await searchStories(prisma, id, 't_', who, { limit: 5 })).toMatchObject({ ok: true, total: 120 })
		// A _ in a label's name is itself, however many labels have one
		await prisma.label.updateMany({
			where: { projectId: id, name: { in: ['other 111', 'other 112', 'other 113'] } },
			data: { name: 'a_' },
		})
		await prisma.label.updateMany({ where: { projectId: id, name: 'other 114' }, data: { name: 'ab1' } })
		expect(await searchStories(prisma, id, 'a_', who, { limit: 5 })).toMatchObject({ ok: true, total: 3 })
		expect(await searchStories(prisma, id, 'sprint -"sprint 1"', who, { limit: 5 })).toMatchObject({ ok: true, total: 88 })
	})
})

describe('the statements it sends', () => {
	it('are few, however many words have a % or _', async () => {
		const { client, count } = countingClient(test.db)
		try {
			await searchStories(client, projectId, 'a_ b_ c_ d_ e_ f% g% h%', { access: 'public', userId: null }, { limit: 50 })
			expect(count()).toBeLessThanOrEqual(8)
		} finally {
			await client.$disconnect()
		}
	})

	it('never read another project’s stories or comments', async () => {
		const { client, sent } = countingClient(test.db)
		try {
			const who = { access: 'owner', userId: users.ana.id } as const
			const query = 'card has:epic owner:rob owner:susan requester:rob label:ui id:1 includedone:true'
			await searchStories(client, projectId, query, who, { limit: 50 })
			await searchStories(client, projectId, 'card', who, { limit: 50 })
			await searchStories(client, projectId, 'billing 50%', who, { limit: 50 })
			expect(sent().length).toBeGreaterThan(5)
			for (const sql of sent()) {
				const binds = Array.from({ length: sql.split('?').length - 1 }, () => 'x')
				const plan = await test.db
					.prepare(`EXPLAIN QUERY PLAN ${sql}`)
					.bind(...binds)
					.all<{ detail: string }>()
				const scans = plan.results.map(r => r.detail).filter(d => /^SCAN (?!sub)/.test(d))
				expect(scans, sql).toEqual([])
			}
		} finally {
			await client.$disconnect()
		}
	})
})
