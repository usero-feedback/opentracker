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
import { countingClient, createTestDb, rowReadingClient } from './d1'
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
async function ask(query: string, user: User | null = users.ana, project = projectId, more: Record<string, string> = {}) {
	const headers = user ? { Cookie: await sessionCookie(context, user) } : undefined
	const params = new URLSearchParams({ q: query, ...more })
	const request = new Request(`http://localhost/tracker/${project}/search?${params}`, { headers })
	return searchLoader({ request, params: { projectId: project }, context })
}
const board = async (query: string, user: User | null = users.ana) => Found.parse(await ask(query, user))
const numbers = async (query: string, user: User | null = users.ana) => (await board(query, user)).rows.map(r => r.number)

describe('what a search finds', () => {
	it.each<[string, number[]]>([
		// Titles, then descriptions and comments: 2 only has it in a comment
		['card', [4, 1, 2]],
		['CARD', [4, 1, 2]],
		['card payments', [1, 2]],
		['"card payments"', [1, 2]],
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
		['billing payments', [1, 2]],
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
		expect(await numbers('card includedone:true')).toEqual([4, 1, 2, 6, 5])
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

	it('takes the number as the board writes it, in any case', async () => {
		for (const query of ['TR-5', 'tr-5', ' Tr-5 ', 'includedone:true TR-5']) {
			const found = await board(query)
			expect(found.rows[0].number, query).toBe(5)
			expect(found.named, query).toEqual([found.rows[0].id])
		}
		expect(await numbers('id:TR-3,#1')).toEqual([3, 1])
		expect(await numbers('-id:tr-3 state:started,rejected')).toEqual([4])
		// Another project's 1 is never this one's, and no story is 99
		expect((await board('TR-99')).rows).toEqual([])
		expect(await numbers('TR-1', null)).toEqual([1])
	})
})

describe('the best match first', () => {
	let ranked = ''
	const who = { access: 'owner', userId: '' } as const
	const find = async (query: string, options: { limit?: number; offset?: number } = {}) => {
		const found = await searchStories(prisma, ranked, query, who, { limit: 100, ...options })
		if (!found.ok) throw new Error(found.error)
		return found.rows.map(r => r.number)
	}

	beforeAll(async () => {
		const project = await prisma.project.create({ data: { name: 'Ranked', userId: users.ana.id, pivotalIdsFrom: null } })
		ranked = project.id
		const label = await prisma.label.create({ data: { projectId: ranked, name: 'walrus team' } })
		// The worst match is the highest on the board in each group, so board order alone would fail
		const places = ['comment', 'description', 'label', 'title', 'title'] as const
		const groups = [
			{ from: 10, state: 'started' },
			{ from: 20, state: 'unscheduled' },
			{ from: 30, state: 'accepted' },
			{ from: 40, state: 'closed' },
		]
		for (const { from, state } of groups) {
			for (const [i, place] of places.entries()) {
				const at = new Date(Date.UTC(2026, 0, 20 - i))
				await prisma.story.create({
					data: {
						projectId: ranked,
						number: from + i,
						title: place === 'title' ? 'Feed the walrus' : 'Feed it',
						description: place === 'description' ? 'A walrus eats' : '',
						type: 'feature',
						state,
						position: from + i,
						acceptedAt: state === 'accepted' ? at : null,
						updatedAt: at,
						labels: { create: place === 'label' ? [{ labelId: label.id }] : [] },
						comments: { create: place === 'comment' ? [{ content: 'For the walrus', authorId: users.ana.id }] : [] },
					},
				})
			}
		}
	})

	const OPEN = [13, 14, 23, 24, 12, 22, 11, 21, 10, 20]
	const DONE = [33, 34, 32, 31, 30]
	const CLOSED = [43, 44, 42, 41, 40]

	it('is the title, then a label, the description and comments, with ties in board order', async () => {
		expect(await find('walrus')).toEqual(OPEN)
	})

	it('comes first among accepted and closed stories too, each after every open one', async () => {
		expect(await find('walrus includedone:true')).toEqual([...OPEN, ...DONE])
		expect(await find('walrus state:accepted')).toEqual(DONE)
		expect(await find('walrus state:closed')).toEqual(CLOSED)
		expect(await find('walrus state:started,accepted,closed')).toEqual([13, 14, 12, 11, 10, ...DONE, ...CLOSED])
	})

	it('needs every word there: the last one found decides', async () => {
		// Each has "feed" in its title
		expect(await find('feed walrus')).toEqual(OPEN)
		expect(await find('feed "the walrus"')).toEqual([13, 14, 23, 24, 10, 20])
	})

	it('is not looked for in a search of keywords, title words or exclusions alone', async () => {
		const board = [10, 11, 12, 13, 14, 20, 21, 22, 23, 24]
		expect(await find('state:started,unscheduled')).toEqual(board)
		expect(await find('name:feed')).toEqual(board)
		expect(await find('-walrus includedone:true')).toEqual([])
		expect(await find('type:feature includedone:true')).toEqual([...board, 30, 31, 32, 33, 34])
	})

	it('pages without a gap or a repeat, however the pages fall', async () => {
		for (const query of [
			'walrus',
			'walrus includedone:true',
			'walrus state:accepted,closed',
			'walrus state:started,accepted,closed',
		]) {
			const all = await find(query)
			for (let limit = 1; limit <= all.length; limit++) {
				const paged: number[] = []
				for (let offset = 0; offset < all.length; offset += limit) paged.push(...(await find(query, { limit, offset })))
				expect(paged, `${query} by ${limit}`).toEqual(all)
			}
		}
	}, 60_000)

	it('never brings back an accepted story that an excluded word rules out', async () => {
		await prisma.story.create({
			data: {
				projectId: ranked,
				number: 50,
				title: 'Otter in the title',
				description: 'And a badger',
				type: 'bug',
				state: 'accepted',
				acceptedAt: day(3),
				comments: { create: [{ content: 'heron', authorId: users.ana.id }] },
			},
		})
		await prisma.story.create({
			data: {
				projectId: ranked,
				number: 51,
				title: 'Other',
				description: 'otter',
				type: 'bug',
				state: 'accepted',
				acceptedAt: day(2),
			},
		})
		expect(await find('otter includedone:true')).toEqual([50, 51])
		for (const word of ['badger', 'heron']) expect(await find(`otter -${word} includedone:true`), word).toEqual([51])
	})

	it('knows a real % or _ from another character when it ranks', async () => {
		const { id } = await prisma.project.create({ data: { name: 'Wild', userId: users.ana.id, pivotalIdsFrom: null } })
		const add = (number: number, state: string, title: string, description = '') =>
			prisma.story.create({
				data: { projectId: id, number, title, description, type: 'bug', state, position: number, acceptedAt: day(1) },
			})
		// Only looks like it in the title, and really has it in the description
		await add(1, 'started', 'roundxtax', 'round_tax')
		await add(2, 'started', 'round_tax')
		await add(3, 'accepted', 'roundxtax')
		await add(4, 'accepted', 'roundxtax', 'round_tax')
		await add(5, 'accepted', 'round_tax')
		const found = await searchStories(prisma, id, 'round_tax includedone:true', who, { limit: 10 })
		expect(found.ok && found.rows.map(r => r.number)).toEqual([2, 1, 5, 4])
	})

	it('ranks up to 1,000 accepted matches, and lists more than that newest first', async () => {
		const { id } = await prisma.project.create({ data: { name: 'Many', userId: users.ana.id, pivotalIdsFrom: null } })
		// The oldest has it in the title, so only ranking brings it to the top
		const add = (from: number, to: number) =>
			prisma.story.createMany({
				data: Array.from({ length: to - from + 1 }, (_, i) => ({
					projectId: id,
					number: from + i,
					title: from + i === 1 ? 'Gecko' : 'Other',
					description: 'gecko',
					type: 'bug',
					state: 'accepted',
					acceptedAt: day(from + i),
				})),
			})
		const pages = async () => {
			const paged: number[] = []
			for (let offset = 0; offset < 1001; offset += 300) {
				const found = await searchStories(prisma, id, 'gecko includedone:true', who, { limit: 300, offset })
				if (!found.ok) throw new Error(found.error)
				paged.push(...found.rows.map(r => r.number))
			}
			return paged
		}
		const newestFirst = (newest: number, oldest: number) => Array.from({ length: newest - oldest + 1 }, (_, i) => newest - i)
		await add(1, 1000)
		expect(await pages()).toEqual([1, ...newestFirst(1000, 2)])
		await add(1001, 1001)
		expect(await pages()).toEqual(newestFirst(1001, 1))
	}, 30_000)

	it('never lists a story without the real _, even with too many to rank by it', async () => {
		const { id } = await prisma.project.create({ data: { name: 'Wilder', userId: users.ana.id, pivotalIdsFrom: null } })
		// Over 20 with it in the title and over 20 that only look like it there, of which all but 45 have it below
		await prisma.story.createMany({
			data: Array.from({ length: 45 }, (_, i) => ({
				projectId: id,
				number: i + 1,
				title: i < 22 ? 'round_tax' : 'roundxtax',
				description: i < 44 ? 'round_tax' : '',
				type: 'bug',
				state: 'accepted',
				acceptedAt: day(i + 1),
			})),
		})
		const found = await searchStories(prisma, id, 'round_tax includedone:true', who, { limit: 100 })
		if (!found.ok) throw new Error(found.error)
		expect(found.total).toBe(44)
		expect(found.rows.map(r => r.number).sort((a, b) => a - b)).toEqual(Array.from({ length: 44 }, (_, i) => i + 1))
	})
})

describe('when nothing matches', () => {
	const Near = z.object({
		near: z
			.object({
				query: z.string(),
				replaced: z.array(z.object({ typed: z.string(), searched: z.string() })),
				rows: z.array(z.object({ number: z.number() })),
				total: z.number(),
				acceptedToo: z.number(),
				closedToo: z.number(),
			})
			.nullable(),
	})
	const near = async (query: string, user: User | null = users.ana) =>
		Near.parse(await ask(query, user, projectId, { near: '1', closed: '1' })).near
	const nearNumbers = async (query: string, user: User | null = users.ana) =>
		(await near(query, user))?.rows.map(r => r.number) ?? null

	it('shows what a near spelling or another form finds, apart from the results', async () => {
		expect(await board('paymnets')).toMatchObject({ rows: [], total: 0, named: [], acceptedToo: 0 })
		expect(await near('paymnets')).toEqual({
			query: 'payments',
			replaced: [{ typed: 'paymnets', searched: 'payments' }],
			rows: [expect.objectContaining({ number: 1 }), expect.objectContaining({ number: 2 })],
			total: 2,
			acceptedToo: 0,
			closedToo: 0,
		})
		expect(await near('designing')).toMatchObject({ query: 'design', total: 1 })
		// The answer is the one its own query gets
		expect(await nearNumbers('paymnets')).toEqual(await numbers('payments'))
	})

	it('is not tried when anything matched, in whatever state', async () => {
		expect(await near('card')).toBeNull()
		// Only an accepted story has "reader", and it is counted
		expect(await board('reader')).toMatchObject({ total: 0, acceptedToo: 1 })
		expect(await near('reader')).toBeNull()
	})

	it('says nothing of a word that only a story left out has', async () => {
		expect(await near('readre')).toBeNull()
		expect(await near('readre includedone:true')).toMatchObject({ query: 'reader includedone:true', total: 1 })
		expect(await near('readre state:accepted')).toMatchObject({ query: 'reader state:accepted', total: 1 })
	})

	it('never swaps a word some story has, in any state, field or label, whatever hides that story', async () => {
		const { id } = await prisma.project.create({
			data: { name: 'Known', userId: users.ana.id, isPublic: true, pivotalIdsFrom: null },
		})
		const add = (number: number, title: string, state: string, more: Record<string, unknown> = {}) =>
			prisma.story.create({ data: { projectId: id, number, title, state, type: 'bug', ...more } })
		await add(1, 'Blocker', 'started')
		const find = async (
			query: string,
			options: { state?: 'started'; filter?: { type: string } },
			access: 'owner' | 'public' = 'owner',
		) => {
			const who = { access, userId: access === 'owner' ? users.ana.id : null }
			const found = await searchStories(prisma, id, query, who, { limit: 5, nearLimit: 5, ...options })
			if (!found.ok) throw new Error(found.error)
			expect(found.total, query).toBe(0)
			return found.near?.query ?? null
		}
		const ways = [
			['bloker', { state: 'started' }],
			['bloker', { filter: { type: 'bug' } }],
			['bloker state:started', {}],
			['bloker type:bug', {}],
		] as const
		for (const [query, options] of ways) expect(await find(query, options), query).toBe(query.replace('bloker', 'blocker'))

		const story = await add(2, 'The bloker itself', 'unstarted', { type: 'chore' })
		const hide = async (change: Parameters<typeof prisma.story.update>[0]['data']) => {
			await prisma.story.update({ where: { id: story.id }, data: change })
			for (const [query, options] of ways) expect(await find(query, options), `${query} ${JSON.stringify(change)}`).toBeNull()
		}
		await hide({ state: 'unstarted' })
		await hide({ state: 'accepted' })
		await hide({ state: 'closed' })
		await hide({ title: 'Other', description: 'a bloker' })
		await hide({ description: '', comments: { create: { content: 'bloker', authorId: users.ana.id } } })
		await prisma.comment.deleteMany({ where: { storyId: story.id } })
		await hide({ labels: { create: { label: { create: { projectId: id, name: 'bloker' } } } } })
		await prisma.label.deleteMany({ where: { projectId: id } })

		// Only a commit has it: the team is told nothing near, and a visitor gets what they would without that commit
		await prisma.comment.create({ data: { storyId: story.id, content: 'bloker', githubLogin: 'octocat' } })
		expect(await find('bloker', { state: 'started' })).toBeNull()
		expect(await find('bloker', { state: 'started' }, 'public')).toBe('blocker')
		await prisma.comment.deleteMany({ where: { storyId: story.id } })
		expect(await find('bloker', { state: 'started' }, 'public')).toBe('blocker')
	})

	it('is worked out for the board only when it asks', async () => {
		expect(await ask('paymnets')).toMatchObject({ total: 0, near: null })
		expect(await ask('paymnets', users.ana, projectId, { closed: '1' })).toMatchObject({ total: 0, near: null })
	})

	it('leaves an excluded word as it was typed', async () =>
		expect(await near('paymnets -(refund paymnets)')).toMatchObject({ query: 'payments -(refund paymnets)', total: 2 }))

	it('takes the nearest word among stories it lists, whatever the others have', async () => {
		const { id } = await prisma.project.create({ data: { name: 'Nearest', userId: users.ana.id, pivotalIdsFrom: null } })
		for (const [i, [title, state]] of [
			// Nearer, but not listed
			['Block a user', 'accepted'],
			['Blocked', 'started'],
			['Block a team', 'closed'],
		].entries()) {
			await prisma.story.create({ data: { projectId: id, number: i + 1, title, state, type: 'bug' } })
		}
		const who = { access: 'owner', userId: users.ana.id } as const
		const found = await searchStories(prisma, id, 'blocks', who, { limit: 5, nearLimit: 5 })
		expect(found).toMatchObject({ total: 0, near: { query: 'blocked', total: 1 } })
	})

	it('shows stories with the whole word before those with it inside another', async () => {
		const { id } = await prisma.project.create({ data: { name: 'Whole', userId: users.ana.id, pivotalIdsFrom: null } })
		const titles = ['Update the logo', 'Updated twice', 'Pick a date', 'Validate it', 'Other', 'Date: now']
		for (const [from, state] of [
			[1, 'unstarted'],
			[11, 'accepted'],
		] as const) {
			await prisma.story.createMany({
				data: titles.map((title, i) => ({
					projectId: id,
					number: from + i,
					position: i,
					title,
					// Whole, but only here, so after every title
					description: title === 'Other' ? 'a date' : '',
					state,
					type: 'bug',
					acceptedAt: state === 'accepted' ? day(20 - i) : null,
				})),
			})
		}
		const who = { access: 'owner', userId: users.ana.id } as const
		const near = async (query: string, nearLimit: number) => {
			const found = await searchStories(prisma, id, query, who, { limit: 50, nearLimit })
			return found.ok ? found.near?.rows.map(r => r.number) : null
		}
		expect(await near('dates', 50)).toEqual([3, 6, 1, 2, 4, 5])
		expect(await near('dates', 2)).toEqual([3, 6])
		expect(await near('dates state:accepted', 50)).toEqual([13, 16, 11, 12, 14, 15])
		expect(await near('dates state:accepted', 2)).toEqual([13, 16])
	})

	it('looks for near words at the start of a title, after a space and after a mark', async () => {
		const { id } = await prisma.project.create({ data: { name: 'Starts', userId: users.ana.id, pivotalIdsFrom: null } })
		const story = await prisma.story.create({ data: { projectId: id, number: 1, title: '', state: 'started', type: 'bug' } })
		const who = { access: 'owner', userId: users.ana.id } as const
		for (const title of [
			'Keyboard',
			'The keyboard',
			'New (keyboard)',
			'[Keyboard] new',
			'A "keyboard"',
			"'Keyboard'",
			'on-keyboard',
			'Mouse/keyboard',
		]) {
			await prisma.story.update({ where: { id: story.id }, data: { title } })
			expect(await searchStories(prisma, id, 'keybord', who, { limit: 5, nearLimit: 5 }), title).toMatchObject({
				near: { query: 'keyboard' },
			})
		}
	})

	it('counts what else the near search leaves out', async () => {
		expect(await near('invoicse OR x')).toBeNull()
		// "design" is in one open title; nothing accepted has it
		expect(await near('desing')).toMatchObject({ query: 'design', acceptedToo: 0 })
	})

	it.each([
		'"paymnets"',
		'card -paymnets label:nothing',
		'name:paymnets',
		'label:biling',
		'paymnets OR zzz',
		'999',
		'TR-99',
		'crad_payments',
		'ui2',
	])('leaves %s as typed', async query => expect(await near(query)).toBeNull())

	it('keeps the rest of the search', async () => {
		expect(await near('paymnets label:billing')).toMatchObject({ query: 'payments label:billing', total: 2 })
		expect(await near('paymnets label:ui')).toBeNull()
		expect(await near('paymnets -label:later')).toBeNull()
		expect(await near('desing owner:rob')).toMatchObject({ query: 'design owner:rob', total: 1 })
		// "Stripe" is in a description
		expect(await near('paymnets stripe')).toMatchObject({ query: 'payments stripe', total: 1 })
	})

	it('gives visitors only what they could have found themselves', async () => {
		for (const visitor of [null, users.stranger]) {
			expect(await nearNumbers('paymnets', visitor)).toEqual([1, 2])
			// Names, emails and old titles are never offered
			for (const query of ['lopes', 'suzan', 'secretcrop', 'platypsu', 'desing requester:rob', 'desing owner:ana'])
				expect(await near(query, visitor), query).toBeNull()
		}
	})

	it('never takes a word from another project', async () => expect(await near('elsewhree')).toBeNull())

	it('leaves tabs from before it with the answer they know', async () => {
		const answer = await ask('paymnets')
		expect(answer).toMatchObject({ query: 'paymnets', rows: [], total: 0, named: [], acceptedToo: 0, closedToo: 0 })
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
		['"card pay', [1, 2]],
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
		expect(await numbers('card '.repeat(24).trim())).toEqual([4, 1, 2])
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
			expect(await numbers('card', visitor)).toEqual([4, 1, 2])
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
		expect(await numbers('card')).toEqual([4, 1, 2])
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
		expect(listed(await mcp({ query: 'card', label: 'billing v2' }))).toEqual([1, 2])
		expect(listed(await mcp({ query: 'card', owner: 'rob@example.com' }))).toEqual([4])
		expect(listed(await mcp({ query: 'card', search: 'invoices' }))).toEqual([2])
		expect(listed(await mcp({ query: 'label:billing', search: '#1' }))).toEqual([1])
		expect(listed(await mcp({ query: 'card', state: 'rejected' }))).toEqual([4])
		expect(await mcp({ query: 'card', state: 'accepted' })).toMatchObject({ totalCount: 2, acceptedNotShown: 0 })
		expect(listed(await rest({ query: 'card', state: 'accepted' }))).toEqual([6, 5])
	})

	it('page through open and accepted stories without a gap or a repeat', async () => {
		for (const query of ['includedone:true', '5 includedone:true', 'card includedone:true']) {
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

	it('keep near matches in a field of their own, so stories only ever holds exact ones', async () => {
		const Near = z.object({
			near: z
				.object({
					query: z.string(),
					replaced: z.array(z.object({ typed: z.string(), searched: z.string() })),
					stories: z.array(z.object({ number: z.number(), url: z.string() })),
					totalCount: z.number(),
					acceptedNotShown: z.number(),
					closedNotShown: z.number(),
				})
				.nullable(),
		})
		const nearOf = async (args: Record<string, unknown>) =>
			Near.parse(okOf(await runTool(listStories, { projectId, ...args }, agent))).near
		expect(await mcp({ query: 'paymnets' })).toMatchObject({ stories: [], totalCount: 0, hasMore: false, nextOffset: null })
		const near = await nearOf({ query: 'paymnets' })
		expect(near).toMatchObject({
			query: 'payments',
			replaced: [{ typed: 'paymnets', searched: 'payments' }],
			totalCount: 2,
			acceptedNotShown: 0,
			closedNotShown: 0,
		})
		expect(near?.stories.map(s => s.number)).toEqual([1, 2])
		// Its query gets the same stories, all of them
		expect(listed(await mcp({ query: near?.query }))).toEqual([1, 2])
		expect((await nearOf({ query: 'paymnets', limit: 1 }))?.stories).toHaveLength(1)
		expect(await nearOf({ query: 'card' })).toBeNull()
		expect(await nearOf({ query: '"paymnets"' })).toBeNull()
		// The other filters hold for it too, and a word they hide is still known to be right
		expect((await nearOf({ query: 'paymnets', type: 'feature' }))?.stories.map(s => s.number)).toEqual([1])
		expect(await nearOf({ query: 'desing', state: 'started' })).toBeNull()
		expect((await nearOf({ query: 'readre', state: 'accepted' }))?.stories.map(s => s.number)).toEqual([6])

		const headers = { Authorization: `Bearer ${apiKey}` }
		const request = new Request('http://localhost/api/x?query=paymnets', { headers })
		const { data } = z.object({ data: Near }).parse(await restStories({ request, params: { projectId }, context }))
		expect(data.near).toMatchObject({ query: 'payments', totalCount: 2 })
		// A list, or a plain `search`, has none
		for (const args of [{}, { search: 'paymnets' }])
			expect(okOf(await runTool(listStories, { projectId, ...args }, agent))).not.toHaveProperty('near')
	})

	it('take TR-5 as an id in `search` too', async () => {
		for (const search of ['TR-5', 'tr-5']) {
			expect(listed(await mcp({ search })), search).toEqual([5])
			expect(listed(await rest({ search })), search).toEqual([5])
			expect(listed(await mcp({ search, query: 'type:feature', state: 'accepted' })), search).toEqual([5])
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
			expect(count(), query).toBeLessThanOrEqual(9)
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

			const { client: reader, returned } = rowReadingClient(test.db)
			const cost = async (query: string, offset = 0) => {
				const before = returned()
				const found = await searchStories(
					reader,
					big.id,
					query,
					{ access: 'owner', userId: users.ana.id },
					{ limit: 50, nearLimit: 50, offset },
				)
				if (!found.ok) throw new Error(found.error)
				return { found, rows: returned() - before }
			}
			try {
				// The 1,000 open ones, twice more to rank them, and one page of the rest
				const deep = await cost('story includedone:true', 15_000)
				expect(deep.found.rows.map(r => r.number)).toEqual(Array.from({ length: 50 }, (_, i) => 5000 - i))
				expect(deep.rows).toBeLessThan(3200)
				// 1,000 titles, then the search for the word they have
				const { found, rows } = await cost('numbre includedone:true')
				expect(found).toMatchObject({ total: 0, near: { query: 'number includedone:true', total: 20_000 } })
				expect(rows).toBeLessThan(4200)
			} finally {
				await reader.$disconnect()
			}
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
			expect(count()).toBeLessThanOrEqual(10)
		} finally {
			await client.$disconnect()
		}
	})

	it('read the titles once, and only when nothing matched and a word may be swapped', async () => {
		const { client, sent, reset } = countingClient(test.db)
		// The rows shown have numbers, and a % or _ is looked up with descriptions
		const titleReads = () =>
			sent().filter(sql => {
				const columns = sql.slice(0, sql.indexOf(' FROM '))
				return columns.includes('`title`') && !/`(?:number|description)`/.test(columns)
			}).length
		try {
			for (const [query, reads] of [
				['card', 0],
				['reader', 0],
				['"paymnets"', 0],
				['round_tax', 0],
				['paymnets', 1],
				['paymnets desing', 1],
				['zzzzzz', 1],
			] as const) {
				reset()
				await searchStories(client, projectId, query, { access: 'public', userId: null }, { limit: 50, nearLimit: 50 })
				expect(titleReads(), query).toBe(reads)
			}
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
			await searchStories(client, projectId, 'paymnets label:billing', who, { limit: 50, nearLimit: 50 })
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
