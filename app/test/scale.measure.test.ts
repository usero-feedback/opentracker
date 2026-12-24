// Measures, does not check: every page at a given size. STORIES=20000 npx vitest run app/test/scale.measure.test.ts --disable-console-intercept
import { PrismaD1 } from '@prisma/adapter-d1'
import { PrismaClient } from '@prisma/client'
import type { LoaderFunctionArgs } from 'react-router'
import { it, vi } from 'vitest'
import { loader as root } from '~/root'
import { loader as profile } from '~/routes/_.profile'
import { loader as apiProjects } from '~/routes/api.projects'
import { loader as apiStories } from '~/routes/api.projects.$projectId.stories'
import { action as mcp } from '~/routes/mcp'
import { action as boardAction, loader as board } from '~/routes/tracker.$projectId'
import { loader as burnup } from '~/routes/tracker.$projectId_.burnup'
import { loader as comments } from '~/routes/tracker.$projectId_.comments'
import { loader as history } from '~/routes/tracker.$projectId_.history'
import { loader as members } from '~/routes/tracker.$projectId_.members'
import { loader as search } from '~/routes/tracker.$projectId_.search'
import { loader as settings } from '~/routes/tracker.$projectId_.settings'
import { loader as projects } from '~/routes/tracker._index'
import { apiKeyStorageFields } from '~/utils/api-auth.server'
import { jsonToFormData } from '~/utils/deserialise'
import { sessionCookie, testContext } from './context'
import { createFarDb } from './far-db'

vi.mock('~/utils/email.server', () => ({ isEmailConfigured: () => false, sendEmailViaSES: vi.fn() }))
const N = Number(process.env.STORIES ?? 125)
const DAY = 864e5

it.skipIf(!process.env.STORIES)('measures', { timeout: 600_000 }, async () => {
	const far = createFarDb()
	const prisma = new PrismaClient({ adapter: new PrismaD1(far.db as unknown as ConstructorParameters<typeof PrismaD1>[0]) })
	const users = await Promise.all(
		Array.from({ length: 12 }, (_, i) => prisma.user.create({ data: { email: `u${i}@example.com`, password: 'x' } })),
	)
	const key = await prisma.apiKey.create({
		data: { name: 'claude', userId: users[1].id, ...(await apiKeyStorageFields('lt_test')) },
	})
	await prisma.project.create({
		data: {
			id: 'p1',
			name: 'Big',
			userId: users[0].id,
			isPublic: true,
			nextStoryNumber: N + 1,
			pivotalIdsFrom: null,
			createdAt: new Date(Date.now() - 400 * DAY),
			members: { create: users.map((u, i) => ({ userId: u.id, role: i ? 'member' : 'owner' })) },
		},
	})
	const L = N >= 1000 ? 60 : 8
	await prisma.label.createMany({
		data: Array.from({ length: L }, (_, i) => ({ id: `l${i}`, projectId: 'p1', name: `label ${i}` })),
	})
	await prisma.epic.createMany({
		data: Array.from({ length: 6 }, (_, i) => ({ id: `e${i}`, projectId: 'p1', labelId: `l${i}`, position: i })),
	})
	// As a long-lived project looks: nine in ten accepted, over a year
	const stateOf = (i: number) =>
		i % 10 < 9 && N > 200
			? 'accepted'
			: i % 20 === 9
				? 'unstarted'
				: i % 40 === 19
					? 'started'
					: i % 5 === 4
						? 'unscheduled'
						: N > 200
							? 'unscheduled'
							: 'accepted'
	const chunk = async <T>(rows: T[], size: number, write: (rows: T[]) => Promise<unknown>) => {
		for (let i = 0; i < rows.length; i += size) await write(rows.slice(i, i + size))
	}
	const all = Array.from({ length: N }, (_, i) => i)
	await chunk(all, 200, rows =>
		prisma.story.createMany({
			data: rows.map(i => {
				const state = stateOf(i)
				return {
					id: `s${i}`,
					projectId: 'p1',
					number: i + 1,
					title: `Story number ${i} about billing`,
					description: 'Some words that say what to do. '.repeat(15),
					type: i % 4 ? 'feature' : 'bug',
					state,
					points: i % 4,
					position: i,
					acceptedAt: state === 'accepted' ? new Date(Date.now() - (i % 380) * DAY) : null,
					startedAt: state === 'started' ? new Date() : null,
					startedByKeyId: state === 'started' ? key.id : null,
					requestedById: users[i % 12].id,
				}
			}),
		}),
	)
	await chunk(all, 400, rows =>
		prisma.storyLabel.createMany({ data: rows.map(i => ({ storyId: `s${i}`, labelId: `l${i % L}` })) }),
	)
	await chunk(all, 400, rows =>
		prisma.storyOwner.createMany({ data: rows.map(i => ({ storyId: `s${i}`, userId: users[i % 12].id })) }),
	)
	await chunk(all, 200, rows =>
		prisma.comment.createMany({
			data: rows.map(i => ({ storyId: `s${i}`, content: 'A comment of some length', authorId: users[i % 12].id })),
		}),
	)
	await chunk(all, 200, rows =>
		prisma.storyEvent.createMany({
			data: rows.map(i => ({ storyId: `s${i}`, projectId: 'p1', field: 'created', actorUserId: users[0].id, actorLabel: 'u0' })),
		}),
	)
	const open = all.filter(i => stateOf(i) === 'unstarted')[0]
	const headers = { Cookie: await sessionCookie(testContext(far.db), users[0]) }
	const bearer = {
		Authorization: 'Bearer lt_test',
		'Content-Type': 'application/json',
		Accept: 'application/json, text/event-stream',
	}
	const call = (name: string, args: object) => ({
		method: 'POST',
		headers: bearer,
		body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }),
	})
	const save = (sent: Record<string, unknown>) => ({ method: 'POST', headers, body: jsonToFormData(sent) })
	const cases: Array<[string, unknown[], string, () => RequestInit]> = [
		['board', [board, root], '/tracker/p1', () => ({ headers })],
		['board, Done', [board], '/tracker/p1?view=done', () => ({ headers })],
		['board, epic open', [board], '/tracker/p1?epic=e0', () => ({ headers })],
		['projects', [projects, root], '/tracker?list', () => ({ headers })],
		['comments', [comments], `/tracker/p1/comments?story=s${open}`, () => ({ headers })],
		['history', [history], `/tracker/p1/history?story=s${open}&moves=1&blockers=1`, () => ({ headers })],
		['search', [search], '/tracker/p1/search?q=billing', () => ({ headers })],
		['settings', [settings], '/tracker/p1/settings', () => ({ headers })],
		['members', [members], '/tracker/p1/members', () => ({ headers })],
		['velocity', [burnup], '/tracker/p1/burnup', () => ({ headers })],
		['profile', [profile, root], '/profile', () => ({ headers })],
		['save: start', [boardAction], '/tracker/p1', () => save({ type: 'transition', storyId: `s${open}`, action: 'start' })],
		['save: comment', [boardAction], '/tracker/p1', () => save({ type: 'addComment', storyId: `s${open}`, content: 'Hi' })],
		['REST projects', [apiProjects], '/api/projects', () => ({ headers: bearer })],
		['REST stories', [apiStories], '/api/projects/p1/stories', () => ({ headers: bearer })],
		['MCP list_projects', [mcp], '/mcp', () => call('list_projects', {})],
		['MCP list_stories', [mcp], '/mcp', () => call('list_stories', { projectId: 'p1' })],
		['MCP get_story', [mcp], '/mcp', () => call('get_story', { projectId: 'p1', storyId: `s${open}` })],
		['MCP my_work', [mcp], '/mcp', () => call('my_work', {})],
		['MCP next_story', [mcp], '/mcp', () => call('next_story', { projectId: 'p1' })],
		['MCP get_plan', [mcp], '/mcp', () => call('get_plan', { projectId: 'p1' })],
		['MCP create_story', [mcp], '/mcp', () => call('create_story', { projectId: 'p1', title: 'New' })],
		['MCP add_comment', [mcp], '/mcp', () => call('add_comment', { projectId: 'p1', storyId: `s${open}`, content: 'Hi' })],
		['MCP update_story', [mcp], '/mcp', () => call('update_story', { projectId: 'p1', storyId: `s${open}`, state: 'finished' })],
	]
	console.log(`SIZE ${N}\npage | waits | with six connections | queries | answer KB | own ms`)
	for (const [name, handlers, path, init] of cases) {
		const once = async () => {
			const context = testContext(far.db)
			return Promise.all(
				handlers.map(h =>
					(h as (a: LoaderFunctionArgs) => Promise<unknown>)({
						request: new Request(`http://localhost${path}`, init()),
						context,
						params: { projectId: 'p1' },
					} as unknown as LoaderFunctionArgs),
				),
			)
		}
		try {
			const { result, trips } = await far.watch(once)
			const first = result[0]
			const text = first instanceof Response ? await first.text() : JSON.stringify(first)
			const isRead = !name.startsWith('save') && !/create|add_|update|next/.test(name)
			let own = NaN
			if (isRead) {
				const t = performance.now()
				await once()
				own = performance.now() - t
			}
			const bad =
				first instanceof Response && first.status >= 400
					? ` STATUS ${first.status}`
					: text.includes('"isError":true')
						? ` ERROR ${text.slice(0, 200)}`
						: ''
			console.log(
				`${name} | ${trips.length} | ${trips.reduce((sum, t) => sum + Math.ceil(t.length / 6), 0)} | ${trips.flat().length} | ${Math.round(text.length / 1024)} | ${Number.isNaN(own) ? '-' : Math.round(own)}${bad}`,
			)
		} catch (e) {
			console.log(`${name} | FAILED ${e instanceof Response ? e.status : String(e).slice(0, 200)}`)
		}
	}
	await prisma.$disconnect()
	far.close()
})
