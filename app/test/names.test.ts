import type { PrismaClient } from '@prisma/client'
import type { AppLoadContext } from 'react-router'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { parseLiveMessage } from '~/live/messages'
import { resetToolCallRateLimit } from '~/mcp/rateLimit'
import { addComment } from '~/mcp/tools/addComment'
import { createStory } from '~/mcp/tools/createStory'
import { getStory } from '~/mcp/tools/getStory'
import { listStories } from '~/mcp/tools/listStories'
import { updateStory } from '~/mcp/tools/updateStory'
import type { McpContext } from '~/mcp/types'
import { loader as rootLoader } from '~/root'
import { action as profileAction, loader as profileLoader } from '~/routes/_.profile'
import { action as boardAction, loader as boardLoader } from '~/routes/tracker.$projectId'
import { loader as commentsLoader } from '~/routes/tracker.$projectId_.comments'
import { loader as csvLoader } from '~/routes/tracker.$projectId_.export[.]csv'
import { loader as jsonLoader } from '~/routes/tracker.$projectId_.export[.]json'
import { loader as historyLoader } from '~/routes/tracker.$projectId_.history'
import { loader as membersLoader } from '~/routes/tracker.$projectId_.members'
import { loader as searchLoader } from '~/routes/tracker.$projectId_.search'
import { loader as projectsLoader } from '~/routes/tracker._index'
import { jsonToFormData } from '~/utils/deserialise'
import { createInvite, findInvite } from '~/utils/members.server'
import { createTrackerDb } from '~/utils/tracker-db.server'
import { sessionCookie, testContext } from './context'
import { applyMigrations, createEmptyDb, createTestDb, MIGRATION_FILES } from './d1'
import { mcpContext, okOf, runTool } from './mcp'

// The AWS SDK doesn't load under vitest; email is unconfigured here anyway
vi.mock('@aws-sdk/client-ses', () => ({ SESClient: class {}, SendEmailCommand: class {} }))

const PEOPLE = ['sam', 'ana', 'vic', 'stranger'] as const
type Who = (typeof PEOPLE)[number]

let test: Awaited<ReturnType<typeof createTestDb>>
let prisma: PrismaClient
const users = {} as Record<Who, { id: string; email: string; cookie: string }>
let agent: McpContext
let projectId = ''
let storyId = ''

// A new context per request, as in the Worker: it holds what one request has read
const fresh = (): AppLoadContext => testContext(test.db)

beforeAll(async () => {
	test = await createTestDb()
	prisma = test.prisma
	for (const who of PEOPLE) {
		const user = await prisma.user.create({ data: { email: `${who}.q84@example.com`, password: 'x' } })
		users[who] = { id: user.id, email: user.email, cookie: await sessionCookie(fresh(), user) }
	}
	agent = await mcpContext(prisma, users.sam, 'claude code')
})

afterAll(async () => {
	await prisma.$disconnect()
	await test.dispose()
})

beforeEach(async () => {
	resetToolCallRateLimit()
	await prisma.user.updateMany({ data: { name: null } })
	const project = await prisma.project.create({
		data: { name: 'Named', userId: users.sam.id, isPublic: true, pivotalIdsFrom: null },
	})
	projectId = project.id
	await prisma.projectMember.createMany({
		data: [
			{ projectId, userId: users.sam.id, role: 'owner' },
			{ projectId, userId: users.ana.id, role: 'member' },
			{ projectId, userId: users.vic.id, role: 'viewer' },
		],
	})
	// Sam's agent files and starts it, so Sam is its requester and owner, and comments; Sam then adds Ana on the board
	storyId = String(okOf(await runTool(createStory, { projectId, title: 'Tax', state: 'started' }, agent)).id)
	await runTool(addComment, { projectId, storyId, content: 'From the agent' }, agent)
	await act('sam', { type: 'addComment', storyId, content: 'From the board' })
	await act('sam', { type: 'addOwner', storyId, userId: users.ana.id })
})

function request(who: Who | null, path: string, body?: Record<string, unknown>): Request {
	const headers = new Headers()
	if (who) headers.set('Cookie', users[who].cookie)
	const url = `http://localhost${path}`
	return body ? new Request(url, { method: 'POST', headers, body: jsonToFormData(body) }) : new Request(url, { headers })
}

const onBoard = (who: Who | null, path = '') => ({
	request: request(who, `/tracker/${projectId}${path}`),
	params: { projectId },
	context: fresh(),
})

async function act(who: Who, body: Record<string, unknown>) {
	const args = { request: request(who, `/tracker/${projectId}`, body), params: { projectId }, context: fresh() }
	const result = await boardAction(args)
	expect(result.init?.status ?? 200).toBe(200)
}

const setName = (who: Who, name: string) =>
	profileAction({ request: request(who, '/profile', { type: 'setName', name }), params: {}, context: fresh() })
const board = async (who: Who | null) => (await boardLoader(onBoard(who))).data
const history = async (who: Who | null) =>
	(await historyLoader(onBoard(who, `/history?story=${storyId}&moves=1&blockers=1`))).data
const comments = async (who: Who | null) => (await commentsLoader(onBoard(who, `/comments?story=${storyId}`))).data.comments
const search = async (who: Who | null, query: string) =>
	JSON.stringify(await searchLoader(onBoard(who, `/search?q=${encodeURIComponent(query)}`)))

async function card(who: Who | null) {
	const story = (await board(who)).currentStories.find(s => s.id === storyId)
	if (!story) throw new Error('no story on the board')
	return story
}

describe('setting a name on the profile page', () => {
	it('saves it cleaned, says what is wrong with a bad one, and empty takes it away', async () => {
		const saved = async () => {
			const args = { request: request('sam', '/profile'), params: {}, context: fresh() }
			return (await profileLoader(args)).user.name
		}
		expect(await saved()).toBeNull()
		expect(await setName('sam', '  Sam\n Lee\u200B ')).toEqual({ savedName: 'Sam Lee' })
		expect(await saved()).toBe('Sam Lee')
		expect(await setName('sam', '<b>Sam</b>')).toEqual({ nameError: "Use letters, numbers, spaces and . , ' - only." })
		expect(await setName('sam', 'x'.repeat(51))).toEqual({ nameError: 'Use 50 characters or fewer.' })
		expect(await saved()).toBe('Sam Lee')
		expect(await setName('sam', '  ')).toEqual({ savedName: null })
		expect(await saved()).toBeNull()
	})

	it('changes nobody else’s name and lets two people have the same one', async () => {
		await setName('sam', 'Sam Lee')
		await setName('ana', 'Sam Lee')
		const names = await prisma.user.findMany({ orderBy: { email: 'asc' }, select: { name: true } })
		expect(names.map(u => u.name)).toEqual(['Sam Lee', 'Sam Lee', null, null])
	})
})

describe('what the team sees', () => {
	it('is the same as before for everyone without a name', async () => {
		expect(await card('vic')).toMatchObject({
			startedByPerson: 'sam.q84',
			startedBy: 'claude code',
			requestedBy: 'sam.q84',
			owners: [
				{ name: 'sam.q84', initials: 'SQ' },
				{ name: 'ana.q84', initials: 'AQ' },
			],
		})
		const entries = (await history('vic')).entries
		expect(entries.find(e => e.newValue === users.ana.email)).toMatchObject({ actor: 'sam.q84', email: null, valueName: null })
	})

	it('is the chosen name on cards, people pickers, members, My work, comments and history', async () => {
		await setName('sam', 'Sam Lee')
		await setName('ana', 'Ana de Souza')
		const story = await card('ana')
		expect(story).toMatchObject({
			startedByPerson: 'Sam Lee',
			startedByEmail: users.sam.email,
			requestedBy: 'Sam Lee',
			requestedByEmail: users.sam.email,
			owners: [
				{ name: 'Sam Lee', initials: 'SL', email: users.sam.email },
				{ name: 'Ana de Souza', initials: 'AS', email: users.ana.email },
			],
		})
		const { me, people } = await board('ana')
		expect(me).toMatchObject({ name: 'Ana de Souza', initials: 'AS' })
		expect(people.map(p => [p.name, p.initials, p.email])).toEqual([
			['Sam Lee', 'SL', users.sam.email],
			['Ana de Souza', 'AS', users.ana.email],
			['vic.q84', 'VQ', users.vic.email],
		])
		const { members } = await membersLoader(onBoard('vic', '/members'))
		expect(members.map(m => [m.name, m.email])).toEqual(people.map(p => [p.name, p.email]))

		const projects = await projectsLoader({ request: request('ana', '/tracker?list'), params: {}, context: fresh() })
		expect(JSON.stringify(projects)).toContain('"startedByPerson":"Sam Lee"')

		expect(await comments('vic')).toMatchObject([
			{ content: 'From the agent', author: 'Sam Lee', authorEmail: users.sam.email, agent: 'claude code' },
			{ content: 'From the board', author: 'Sam Lee', authorEmail: users.sam.email, agent: null },
		])
		const { entries } = await history('ana')
		expect(entries.find(e => e.newValue === users.ana.email)).toMatchObject({
			actor: 'Sam Lee',
			actorKind: 'person',
			email: users.sam.email,
			valueName: 'Ana de Souza',
		})
		const root = await rootLoader({ request: request('ana', '/'), params: {}, context: fresh() })
		expect(root.user).toEqual({ id: users.ana.id, email: users.ana.email, name: 'Ana de Souza' })
	})

	it('finds stories by the name and still by the part of the email', async () => {
		await setName('ana', 'Zoe Quinn')
		for (const query of [
			'owner:zoe',
			'owner:"zoe quinn"',
			'owner:quinn',
			'owner:ZQ',
			'owner:ana',
			'owner:ana.q84',
			'requester:sam',
		]) {
			expect(await search('vic', query), query).toContain(storyId)
		}
		for (const query of ['owner:nobody', 'requester:zoe']) expect(await search('vic', query), query).not.toContain(storyId)
	})

	it('tells an outsider an invite is from the name and its email, and only the short email without one', async () => {
		const invite = async (email: string) => {
			const invitedBy = { id: users.sam.id, sessionVersion: 0 }
			const created = await createInvite(prisma, { projectId, email, role: 'member', invitedBy, secret: 's' })
			if (!created.ok) throw new Error(created.error)
			return (await findInvite(prisma, created.token))?.inviterName
		}
		expect(await invite('new@example.com')).toBe('sam.q84')
		await setName('sam', 'Sam Lee')
		expect(await invite('new@example.com')).toBe(`Sam Lee (${users.sam.email})`)
	})
})

describe('whose agent it was, in history', () => {
	it('names the person first, also for your own agent', async () => {
		for (const who of ['sam', 'ana', 'vic'] as const) {
			const byAgent = (await history(who)).entries.filter(e => e.actorKind === 'agent')
			expect(byAgent.length).toBeGreaterThan(0)
			for (const entry of byAgent) expect(entry).toMatchObject({ person: 'sam.q84', actor: 'claude code' })
		}
	})

	it('shows the agent alone once its key is deleted, and the comment as its author’s', async () => {
		const spare = await mcpContext(prisma, users.sam, 'spare laptop')
		await runTool(updateStory, { projectId, storyId, title: 'Tax v2' }, spare)
		await runTool(addComment, { projectId, storyId, content: 'From the spare' }, spare)
		const entry = async () => (await history('ana')).entries.find(e => e.field === 'title')
		const comment = async () => (await comments('ana')).find(c => c.content === 'From the spare')
		expect(await entry()).toMatchObject({ person: 'sam.q84', actor: 'spare laptop' })
		expect(await comment()).toMatchObject({ author: 'sam.q84', agent: 'spare laptop' })

		await prisma.apiKey.delete({ where: { id: spare.user.apiKey.id } })
		expect(await entry()).toMatchObject({ person: null, actor: 'spare laptop', email: null })
		expect(await comment()).toMatchObject({ author: 'sam.q84', agent: null })
	})

	it('gives nobody’s name away to a history that only mentions their email', async () => {
		await setName('stranger', 'Secret Name')
		await prisma.storyEvent.create({
			data: { storyId, projectId, actorLabel: 'import', field: 'owner', newValue: users.stranger.email },
		})
		const data = await history('sam')
		expect(data.entries.some(e => e.newValue === users.stranger.email && e.valueName === null)).toBe(true)
		expect(JSON.stringify(data)).not.toContain('Secret Name')
	})
})

describe('a visitor to a public board', () => {
	it('gets exactly what they got before anyone chose a name', async () => {
		const everything = async (who: Who | null) => {
			const data = {
				board: await board(who),
				history: await history(who),
				comments: await comments(who),
			}
			// What time does to the data between two loads
			return JSON.parse(JSON.stringify(data, (key, value: unknown) => (key === 'updatedAt' ? null : value)))
		}
		const before = [await everything(null), await everything('stranger')]
		await setName('sam', 'Zoe Quinn')
		await setName('ana', 'Bo Yang')
		expect([await everything(null), await everything('stranger')]).toEqual(before)

		const text = JSON.stringify(before)
		for (const secret of ['@example.com', 'q84', 'claude code', 'Zoe', 'Quinn', 'Bo Yang', 'ZQ', 'BY']) {
			expect(text, secret).not.toContain(secret)
		}
	})

	it('still reads "Agent moved this", and comments without a name or a sign of the agent', async () => {
		await setName('sam', 'Zoe Quinn')
		const byAgent = (await history(null)).entries.filter(e => e.actorKind === 'agent')
		expect(byAgent.length).toBeGreaterThan(0)
		for (const entry of byAgent) expect(entry).toMatchObject({ actor: 'Agent', person: null, email: null, valueName: null })
		for (const comment of await comments(null)) expect(comment).toMatchObject({ author: null, authorEmail: null, agent: null })
		expect((await card(null)).owners.map(o => o.initials)).toEqual(['SQ', 'AQ'])
	})

	it('isn’t told by the live board that someone changed their name', async () => {
		const context = fresh()
		await profileAction({ request: request('sam', '/profile', { type: 'setName', name: 'Zoe Quinn' }), params: {}, context })
		expect([...context.liveChanges]).toEqual([])
		// All a live update ever holds
		const update = { type: 'changed', at: 1, name: 'Zoe Quinn' }
		expect(parseLiveMessage(JSON.stringify(update))).toEqual({ type: 'changed', at: 1 })
	})

	it('can’t find out a name, or its initials, by searching', async () => {
		await setName('ana', 'Zoe Quinn')
		for (const who of [null, 'stranger'] as const) {
			for (const query of ['owner:zoe', 'owner:ZQ', 'owner:"Zoe Quinn"', 'requester:zoe']) {
				expect(await search(who, query), query).not.toContain(storyId)
			}
			expect(await search(who, 'owner:AQ')).toContain(storyId)
		}
	})
})

describe('what agents and exports get', () => {
	it('keeps every field they had and adds the names', async () => {
		await setName('sam', 'Sam Lee')
		const story = okOf(await runTool(getStory, { projectId, storyId }, agent))
		expect(story).toMatchObject({
			requestedBy: 'sam.q84',
			requestedByName: 'Sam Lee',
			owners: [users.sam.email, users.ana.email],
			ownerNames: ['Sam Lee', 'ana.q84'],
			comments: [
				{ author: 'sam.q84', authorName: 'Sam Lee', agent: 'claude code' },
				{ author: 'sam.q84', authorName: 'Sam Lee', agent: null },
			],
			history: expect.arrayContaining([
				expect.objectContaining({ actor: 'claude code', actorType: 'apiKey', person: 'Sam Lee', field: 'created' }),
				expect.objectContaining({ actor: 'sam.q84', actorType: 'person', person: 'Sam Lee', newValue: users.ana.email }),
			]),
		})
		const found = okOf(await runTool(listStories, { projectId, query: 'owner:"Sam Lee"' }, agent))
		expect(found).toMatchObject({ stories: [{ id: storyId, requestedBy: 'sam.q84', requestedByName: 'Sam Lee' }] })
	})

	it('leaves names out of both exports, which know people by email', async () => {
		await setName('sam', 'Sam Lee')
		const files = [await csvLoader(onBoard('sam', '/export.csv')), await jsonLoader(onBoard('sam', '/export.json'))]
		for (const file of files) {
			const text = await file.text()
			expect(text).toContain(users.sam.email)
			expect(text).not.toContain('Sam Lee')
		}
	})
})

describe('the migration', () => {
	it('keeps what is there, and an old version still serving can go on writing', async () => {
		const { db, dispose } = await createEmptyDb()
		try {
			const added = MIGRATION_FILES.findIndex(file => file.startsWith('0029'))
			await applyMigrations(db, MIGRATION_FILES.slice(0, added))
			const now = new Date().toISOString()
			const addUser = (id: string) =>
				db
					.prepare('INSERT INTO "User" ("id", "email", "password", "updatedAt") VALUES (?, ?, ?, ?)')
					.bind(id, `${id}@example.com`, 'x', now)
					.run()
			await addUser('before')
			await applyMigrations(db, MIGRATION_FILES.slice(added))
			// The old version names the columns it knows, so its writes leave the new ones null
			await addUser('after')
			const { results } = await db.prepare('SELECT "id", "name" FROM "User" ORDER BY "id"').all()
			expect(results).toEqual([
				{ id: 'after', name: null },
				{ id: 'before', name: null },
			])
		} finally {
			await dispose()
		}
	}, 30_000)
})

it('a comment written before agents were kept on them shows its author alone', async () => {
	const { id } = await prisma.comment.create({ data: { storyId, content: 'Old', authorId: users.sam.id } })
	const all = await createTrackerDb(prisma, projectId).getStoryComments(storyId)
	expect(all.find(c => c.id === id)).toMatchObject({ author: 'sam.q84', agent: null })
})
