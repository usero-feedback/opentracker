// Keeps pages fast: how many trips to the database, one after another, each makes before it answers, and how many queries in all.
// Over a limit? Read docs/PERFORMANCE.md first. A trip that makes the page better is fine; raise the number in the same commit.
import { PrismaD1 } from '@prisma/adapter-d1'
import { PrismaClient } from '@prisma/client'
import type { LoaderFunctionArgs } from 'react-router'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { loader as rootLoader } from '~/root'
import { action as mcpAction } from '~/routes/mcp'
import { action as boardAction, loader as boardLoader } from '~/routes/tracker.$projectId'
import { loader as burnupLoader } from '~/routes/tracker.$projectId_.burnup'
import { loader as changedLoader } from '~/routes/tracker.$projectId_.changed'
import { loader as commentsLoader } from '~/routes/tracker.$projectId_.comments'
import { loader as descriptionsLoader } from '~/routes/tracker.$projectId_.descriptions'
import { loader as historyLoader } from '~/routes/tracker.$projectId_.history'
import { loader as membersLoader } from '~/routes/tracker.$projectId_.members'
import { loader as searchLoader } from '~/routes/tracker.$projectId_.search'
import { loader as settingsLoader } from '~/routes/tracker.$projectId_.settings'
import { loader as projectsLoader } from '~/routes/tracker._index'
import { loader as namesLoader } from '~/routes/tracker.names'
import { apiKeyStorageFields } from '~/utils/api-auth.server'
import { jsonToFormData } from '~/utils/deserialise'
import { sessionCookie, testContext } from './context'
import { createFarDb } from './far-db'

vi.mock('~/utils/email.server', () => ({ isEmailConfigured: () => false, sendEmailViaSES: vi.fn() }))

const DAY = 24 * 60 * 60 * 1000
const STATES = ['accepted', 'unstarted', 'unscheduled', 'started', 'accepted', 'rejected']
const KEY = 'lt_test'
const far = createFarDb()
const prisma = new PrismaClient({ adapter: new PrismaD1(far.db as unknown as ConstructorParameters<typeof PrismaD1>[0]) })
let cookie: string

beforeAll(async () => {
	const people = await Promise.all(
		['ann', 'bo', 'cy'].map(name => prisma.user.create({ data: { email: `${name}@example.com`, password: 'x' } })),
	)
	const key = await prisma.apiKey.create({ data: { name: 'claude', userId: people[1].id, ...(await apiKeyStorageFields(KEY)) } })
	for (const project of ['p1', 'p2']) {
		await prisma.project.create({
			data: {
				id: project,
				name: project,
				userId: people[0].id,
				isPublic: true,
				nextStoryNumber: 100,
				createdAt: new Date(Date.now() - 60 * DAY),
				members: { create: people.map((person, i) => ({ userId: person.id, role: i === 0 ? 'owner' : 'member' })) },
			},
		})
		for (const n of [0, 1, 2]) {
			const id = `${project}-label${n}`
			await prisma.label.create({ data: { id, projectId: project, name: `label ${n}` } })
			if (n < 2) await prisma.epic.create({ data: { id: `${project}-epic${n}`, projectId: project, labelId: id, position: n } })
		}
		for (let n = 0; n < 24; n++) {
			const state = STATES[n % STATES.length]
			const author = people[n % 3].id
			await prisma.story.create({
				data: {
					id: `${project}-s${n}`,
					projectId: project,
					number: n + 1,
					title: `Story ${n}`,
					type: 'feature',
					state,
					points: n % 4,
					position: n,
					acceptedAt: state === 'accepted' ? new Date(Date.now() - n * DAY) : null,
					startedAt: state === 'started' ? new Date() : null,
					startedByKeyId: state === 'started' ? key.id : null,
					requestedById: author,
					labels: { create: { labelId: `${project}-label${n % 3}` } },
					owners: { create: { userId: author } },
					comments: {
						create: [
							{ content: 'One', authorId: author },
							{ content: 'Two', authorId: people[1].id, apiKeyId: key.id },
						],
					},
					events: { create: { projectId: project, field: 'created', actorKeyId: key.id, actorLabel: 'claude' } },
				},
			})
		}
		await prisma.story.create({
			data: { id: `${project}-closed`, projectId: project, number: 25, title: 'Story closed', type: 'feature', state: 'closed' },
		})
		await prisma.storyBlocker.create({ data: { projectId: project, storyId: `${project}-s1`, blockerId: `${project}-s7` } })
	}
	cookie = await sessionCookie(testContext(far.db), people[0])
})

afterAll(async () => {
	await prisma.$disconnect()
	far.close()
})

type Handler = (args: LoaderFunctionArgs) => Promise<unknown>

/** What a handler answered with: a Response, or React Router's data() around a status. */
function statusOf(answer: unknown): number {
	if (answer instanceof Response) return answer.status
	const init = typeof answer === 'object' && answer !== null && 'init' in answer ? answer.init : null
	return typeof init === 'object' && init !== null && 'status' in init && typeof init.status === 'number' ? init.status : 200
}

/** Runs these together in one request, as React Router runs a page's loaders. */
async function visit(handlers: unknown[], path: string, init: RequestInit = {}) {
	const context = testContext(far.db)
	const url = `http://localhost${path}`
	const run = (handler: unknown) =>
		(handler as Handler)({
			request: new Request(url, init),
			context,
			params: { projectId: 'p1' },
		} as unknown as LoaderFunctionArgs)
	const { result, trips } = await far.watch(() => Promise.all(handlers.map(run)))
	// An error is cheap, and says nothing about the page
	for (const answer of result) expect(statusOf(answer), `${path} failed`).toBeLessThan(400)
	const queries = trips.flat().length
	const sent = trips.map((sqls, i) => sqls.map(sql => `  ${i + 1}. ${sql.slice(0, 160)}`).join('\n')).join('\n')
	return { result: result[0], trips: trips.length, queries, sent }
}

function expectWithin(seen: Awaited<ReturnType<typeof visit>>, limit: [trips: number, queries: number], name: string) {
	if (process.env.TRIPS)
		console.log(`${name}: ${seen.trips} trips, ${seen.queries} queries${process.env.TRIPS === name ? `\n${seen.sent}` : ''}`)
	expect(seen.trips, `${name} waits for the database ${seen.trips} times in a row:\n${seen.sent}`).toBeLessThanOrEqual(limit[0])
	expect(seen.queries, `${name} sends ${seen.queries} queries:\n${seen.sent}`).toBeLessThanOrEqual(limit[1])
}

// No retry: a save tried twice is a different, cheaper save
describe('trips to the database', () => {
	const visitor = {}
	const member = () => ({ headers: { Cookie: cookie } })

	it.each<[string, unknown[], string, boolean, [number, number]]>([
		// One query is the number of the project's last change, in the first trip: a board that has it can later ask for what is newer
		['board', [boardLoader, rootLoader], '/tracker/p1', true, [4, 26]],
		['public board', [boardLoader, rootLoader], '/tracker/p1', false, [5, 27]],
		['board with an epic open', [boardLoader], '/tracker/p1?epic=p1-epic0', true, [5, 35]],
		['board on Done', [boardLoader], '/tracker/p1?view=done', true, [5, 23]],
		// p1-s7 is a blocker, so p1-s1 comes with it; p1-s0 is accepted, so velocity does
		['changed stories', [changedLoader], '/tracker/p1/changed?id=p1-s7', true, [5, 16]],
		['changed stories for the public', [changedLoader], '/tracker/p1/changed?id=p1-s7', false, [6, 16]],
		['an accepted story changed', [changedLoader], '/tracker/p1/changed?id=p1-s0', true, [4, 16]],
		['projects', [projectsLoader, rootLoader], '/tracker', true, [6, 21]],
		['project names', [namesLoader], '/tracker/names', true, [2, 3]],
		['comments', [commentsLoader], '/tracker/p1/comments?story=p1-s1', true, [3, 9]],
		['descriptions', [descriptionsLoader], '/tracker/p1/descriptions?story=p1-s1&story=p1-s2', true, [2, 4]],
		['history', [historyLoader], '/tracker/p1/history?story=p1-s1&moves=1&blockers=1', true, [4, 24]],
		// Two of the queries rank what it finds: in the title, then with the description; one more when a label has the word
		['search', [searchLoader], '/tracker/p1/search?q=Story&closed=1', true, [3, 9]],
		// The titles, then the same search with a word swapped
		['search with a typo', [searchLoader], '/tracker/p1/search?q=Storey&closed=1&near=1', true, [6, 16]],
		['search with a typo, not asked', [searchLoader], '/tracker/p1/search?q=Storey&closed=1', true, [3, 9]],
		['search of accepted and closed', [searchLoader], '/tracker/p1/search?q=state:accepted,closed&closed=1', true, [3, 8]],
		['settings', [settingsLoader], '/tracker/p1/settings', true, [2, 7]],
		['members', [membersLoader], '/tracker/p1/members', true, [3, 6]],
		['velocity', [burnupLoader], '/tracker/p1/burnup', true, [2, 4]],
	])('%s', async (name, handlers, path, signedIn, limit) => {
		expectWithin(await visit(handlers, path, signedIn ? member() : visitor), limit, name)
	})

	it.each<[string, Record<string, unknown>, [number, number]]>([
		['start a story', { type: 'transition', storyId: 'p1-s1', action: 'start' }, [8, 13]],
		['comment', { type: 'addComment', storyId: 'p1-s7', content: 'Hello' }, [8, 15]],
		['close with a comment', { type: 'close', storyId: 'p1-s2', content: 'No' }, [10, 16]],
		['reopen', { type: 'reopen', storyId: 'p1-closed' }, [5, 7]],
		['edit a title', { type: 'update', storyId: 'p1-s7', title: 'Renamed' }, [10, 20]],
		[
			'drop a story',
			{ type: 'reorder', storyId: 'p1-s8', column: 'icebox', from: 'icebox', above: ['p1-s14'], below: [], at: 14 },
			[9, 12],
		],
	])('%s', async (name, sent, limit) => {
		expectWithin(
			await visit([boardAction], '/tracker/p1', { ...member(), method: 'POST', body: jsonToFormData(sent) }),
			limit,
			name,
		)
	})

	it.each<[string, Record<string, unknown>, [number, number]]>([
		['list_projects', {}, [5, 8]],
		['list_stories', { projectId: 'p1' }, [10, 24]],
		// Finds which stories, then reads them whole
		['list_stories, a search', { projectId: 'p1', query: 'Story' }, [11, 25]],
		// The titles, then a second search
		['list_stories, a typo', { projectId: 'p1', query: 'Storey' }, [14, 32]],
		// First asks whether a story it leaves out has the word
		['list_stories, a typo in one state', { projectId: 'p1', query: 'Storey', state: 'started' }, [14, 28]],
		['get_story', { projectId: 'p1', storyId: 'p1-s1' }, [7, 27]],
		['my_work', {}, [9, 17]],
		['get_plan', { projectId: 'p1' }, [9, 16]],
		['list_epics', { projectId: 'p1' }, [9, 15]],
		['add_comment', { projectId: 'p1', storyId: 'p1-s1', content: 'Done' }, [13, 24]],
		['update_story', { projectId: 'p1', storyId: 'p1-s13', state: 'started' }, [18, 38]],
	])('MCP %s', async (label, args, limit) => {
		const [name] = label.split(',')
		const seen = await visit([mcpAction], '/mcp', {
			method: 'POST',
			headers: {
				Authorization: `Bearer ${KEY}`,
				'Content-Type': 'application/json',
				Accept: 'application/json, text/event-stream',
			},
			body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }),
		})
		const reply = await (seen.result as Response).text()
		expect(reply).toContain('"result"')
		expect(reply).not.toContain('"isError":true')
		expectWithin(seen, limit, label)
	})
})
