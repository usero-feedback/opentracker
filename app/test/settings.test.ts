import { PrismaD1 } from '@prisma/adapter-d1'
import { PrismaClient } from '@prisma/client'
import type { AppLoadContext } from 'react-router'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { action as boardAction, loader as boardLoader } from '~/routes/tracker.$projectId'
import { loader as burnupLoader } from '~/routes/tracker.$projectId_.burnup'
import { action as settingsAction, loader as settingsLoader } from '~/routes/tracker.$projectId_.settings'
import type { MemberRole } from '~/utils/board-access'
import { jsonToFormData } from '~/utils/deserialise'
import { iterationNumberAt, iterationStartDate, MAX_REPORTED_ITERATIONS, startWeekday } from '~/utils/iterations'
import { changedSettings, projectCalendar, type ProjectSettings } from '~/utils/project-settings'
import { saveProjectSettings } from '~/utils/project-settings.server'
import { sessionCookie, testContext } from './context'
import { applyMigrations, createEmptyDb, createTestDb, MIGRATION_FILES } from './d1'

// The AWS SDK doesn't load under vitest; email is unconfigured here anyway
vi.mock('@aws-sdk/client-ses', () => ({ SESClient: class {}, SendEmailCommand: class {} }))

const ROLES = ['owner', 'member', 'viewer'] as const
type Who = MemberRole | 'stranger'
const DAY = 24 * 60 * 60 * 1000

let prisma: PrismaClient
let dispose: () => Promise<void>
let context: AppLoadContext
const users = {} as Record<Who, { id: string; cookie: string }>
let projectId = ''

beforeAll(async () => {
	const db = await createTestDb()
	prisma = db.prisma
	dispose = db.dispose
	context = testContext(db.db)
	for (const who of [...ROLES, 'stranger'] as const) {
		const user = await prisma.user.create({ data: { email: `${who}@example.com`, password: 'x' } })
		users[who] = { id: user.id, cookie: await sessionCookie(context, user) }
	}
})

afterAll(async () => {
	await prisma.$disconnect()
	await dispose()
})

// Iteration 4 is in progress, three weeks and a day in
const started = new Date(Date.now() - 22 * DAY)

beforeEach(async () => {
	const project = await prisma.project.create({ data: { name: 'Acme', userId: users.owner.id, createdAt: started } })
	projectId = project.id
	await prisma.projectMember.createMany({ data: ROLES.map(role => ({ projectId, userId: users[role].id, role })) })
	context.liveChanges.clear()
})

const defaults = (): ProjectSettings => ({
	name: 'Acme',
	iterationLength: 7,
	startWeekday: startWeekday(projectCalendar({ createdAt: started, iterationLength: 7, iterationSchedule: null }), new Date()),
	pointScale: 'powers',
	initialVelocity: 10,
	velocityWindow: 3,
	estimateBugsAndChores: false,
})

function request(path: string, who: Who, body?: Record<string, unknown>): Request {
	const headers = new Headers({ Cookie: users[who].cookie })
	const url = `http://localhost/tracker/${projectId}${path}`
	return body ? new Request(url, { method: 'POST', headers, body: jsonToFormData(body) }) : new Request(url, { headers })
}

async function settle<T>(run: () => Promise<T>): Promise<T | Response> {
	try {
		return await run()
	} catch (thrown) {
		if (thrown instanceof Response) return thrown
		throw thrown
	}
}

const save = (who: Who, changes: Partial<ProjectSettings>, base: Partial<ProjectSettings> = {}) =>
	settle(() =>
		settingsAction({
			request: request('/settings', who, { type: 'save', ...changes, base }),
			params: { projectId },
			context,
		}),
	)
const board = async (who: Who = 'owner') => {
	const result = await settle(() => boardLoader({ request: request('', who), params: { projectId }, context }))
	if (result instanceof Response) throw new Error(`board got ${result.status}`)
	return result.data
}
const report = async () => {
	const response = await burnupLoader({ request: request('/burnup', 'owner'), params: { projectId }, context })
	const body: { bars: Array<{ iteration: number; points: number }>; burnup: Array<{ accepted: number }> } = await response.json()
	return body
}
const boardWrite = (body: Record<string, unknown>) =>
	boardAction({ request: request('', 'member', body), params: { projectId }, context })
const status = (result: unknown) =>
	result instanceof Response ? result.status : ((result as { init?: { status?: number } | null }).init?.status ?? 200)

async function acceptedStory(points: number, acceptedAt: Date, type = 'feature') {
	const number = (await prisma.story.count({ where: { projectId } })) + 1
	return prisma.story.create({
		data: { projectId, number, title: `Story ${number}`, type, state: 'accepted', points, acceptedAt, iteration: 1 },
	})
}

describe('who can open settings', () => {
	it('is owners only: members and viewers are told so, strangers get a 404, and nobody else changes anything', async () => {
		expect(
			status(await settle(() => settingsLoader({ request: request('/settings', 'owner'), params: { projectId }, context }))),
		).toBe(200)
		for (const who of ['member', 'viewer', 'stranger'] as const) {
			const refused = who === 'stranger' ? 404 : 403
			const page = await settle(() => settingsLoader({ request: request('/settings', who), params: { projectId }, context }))
			expect(status(page), who).toBe(refused)
			expect(status(await save(who, { name: 'Mine now' })), who).toBe(refused)
			const remove = await settle(() =>
				settingsAction({
					request: request('/settings', who, { type: 'delete', confirmName: 'Acme' }),
					params: { projectId },
					context,
				}),
			)
			expect(status(remove), who).toBe(refused)
		}
		expect((await prisma.project.findUniqueOrThrow({ where: { id: projectId } })).name).toBe('Acme')
	})

	it('tells a stranger nothing: a private or public project looks as missing as one that never was', async () => {
		const open = async (id: string) => {
			const url = `http://localhost/tracker/${id}/settings`
			const strangers = new Request(url, { headers: { Cookie: users.stranger.cookie } })
			const page = await settle(() => settingsLoader({ request: strangers, params: { projectId: id }, context }))
			if (!(page instanceof Response)) throw new Error('settings opened for a stranger')
			return { status: page.status, text: await page.text() }
		}
		const missing = await open('no-such-project')
		expect(missing.status).toBe(404)
		expect(await open(projectId)).toEqual(missing)
		await prisma.project.update({ where: { id: projectId }, data: { isPublic: true } })
		expect(await open(projectId)).toEqual(missing)
	})
})

describe('changing the iteration length', () => {
	it('keeps past iterations and their accepts, re-plans from the current one, and pings open boards', async () => {
		const before = await board()
		expect(iterationNumberAt(before.project.calendar, new Date())).toBe(4)
		const past = await acceptedStory(2, new Date(started.getTime() + 8 * DAY))

		expect(status(await save('owner', { iterationLength: 14 }))).toBe(200)
		expect(context.liveChanges.has(projectId)).toBe(true)

		const after = await board()
		const { calendar } = after.project
		expect(iterationNumberAt(calendar, new Date())).toBe(4)
		for (const n of [1, 2, 3, 4]) expect(iterationStartDate(calendar, n)).toEqual(iterationStartDate(before.project.calendar, n))
		expect(iterationNumberAt(calendar, past.acceptedAt ?? new Date())).toBe(2)
		// The next one is two weeks after the current one started
		const next = iterationStartDate(calendar, 5).getTime() - iterationStartDate(calendar, 4).getTime()
		expect(next / DAY).toBe(14)
		expect(after.project.iterationLength).toBe(14)
		expect((await report()).bars.find(bar => bar.iteration === 2)?.points).toBe(2)
	})

	it('moves the start day for later iterations and can change again', async () => {
		const wednesday = 3
		await save('owner', { startWeekday: wednesday })
		const first = (await board()).project.calendar
		expect(iterationStartDate(first, 5).getUTCDay()).toBe(wednesday)
		expect(iterationStartDate(first, 4)).toEqual(
			iterationStartDate(projectCalendar({ createdAt: started, iterationLength: 7, iterationSchedule: null }), 4),
		)

		await save('owner', { iterationLength: 21, startWeekday: wednesday })
		const second = (await board()).project.calendar
		expect(iterationStartDate(second, 6).getTime() - iterationStartDate(second, 5).getTime()).toBe(21 * DAY)
	})

	it('only takes 1 to 4 weeks, but keeps a length set in days until it changes', async () => {
		expect(await saveProjectSettings(prisma, projectId, { ...defaults(), iterationLength: 10 })).toEqual({
			ok: false,
			error: 'Iterations run 1, 2, 3 or 4 weeks.',
		})
		await prisma.project.update({ where: { id: projectId }, data: { iterationLength: 10 } })
		const weekday = startWeekday(
			projectCalendar({ createdAt: started, iterationLength: 10, iterationSchedule: null }),
			new Date(),
		)
		expect(await saveProjectSettings(prisma, projectId, { ...defaults(), iterationLength: 10, startWeekday: weekday })).toEqual({
			ok: true,
		})
		const row = await prisma.project.findUniqueOrThrow({ where: { id: projectId } })
		expect(row).toMatchObject({ iterationLength: 10, iterationSchedule: null })
	})

	it("leaves another owner's change alone when a page opened before it saves something else", async () => {
		const stale = defaults()
		await save('owner', { iterationLength: 14, pointScale: 'linear' })
		const planned = (await board()).project.calendar

		const edited = { ...stale, name: 'Acme Ltd' }
		expect(changedSettings(stale, edited)).toEqual({ name: 'Acme Ltd' })
		expect(status(await save('owner', changedSettings(stale, edited)))).toBe(200)
		const after = (await board()).project
		expect(after).toMatchObject({ name: 'Acme Ltd', iterationLength: 14, pointValues: [0, 1, 2, 3] })
		expect(after.calendar).toEqual(planned)
	})

	it("asks before a save goes over another owner's change to the same setting", async () => {
		const stale = defaults()
		await save('owner', { name: 'Theirs', pointScale: 'linear' })

		const refused = await save('owner', { name: 'Mine', velocityWindow: 4 }, stale)
		expect(refused).toMatchObject({
			data: {
				type: 'overtaken',
				now: { name: 'Theirs' },
				error: 'Someone else changed the name to "Theirs". Save again to use yours.',
			},
		})
		// A status under 400, so the page reloads what they changed
		expect(status(refused)).toBe(200)
		expect((await board()).project.name).toBe('Theirs')

		expect(await save('owner', { name: 'Mine', velocityWindow: 4 }, { ...stale, name: 'Theirs' })).toMatchObject({
			data: { type: 'saved' },
		})
		expect((await board()).project).toMatchObject({ name: 'Mine', velocityWindow: 4 })
	})

	it('reports at most ten years of iterations, whatever schedule is stored', async () => {
		const iterationSchedule = JSON.stringify([
			{ from: 1, start: '2026-01-01T00:00:00.000Z', length: 1 },
			{ from: 1_000_000, start: '2026-01-02T00:00:00.000Z', length: 7 },
		])
		await prisma.project.update({ where: { id: projectId }, data: { iterationSchedule } })
		await acceptedStory(2, new Date('2026-01-01T12:00:00Z'))
		const body = await report()
		expect(body.bars).toHaveLength(MAX_REPORTED_ITERATIONS)
		expect(body.burnup).toHaveLength(MAX_REPORTED_ITERATIONS)
		expect(body.burnup.at(-1)?.accepted).toBe(2)
	})

	it('plans new work into the same current iteration', async () => {
		await save('owner', { iterationLength: 28 })
		const created = await boardWrite({ type: 'create', title: 'New', storyType: 'feature', iterationId: 'current' })
		expect(status(created)).toBe(200)
		expect((await prisma.story.findFirstOrThrow({ where: { projectId, title: 'New' } })).iteration).toBe(4)
	})
})

describe('point scale on the board', () => {
	it("offers and accepts only the project's scale; stories keep points from an earlier one", async () => {
		const create = (points: string) => boardWrite({ type: 'create', title: `P${points}`, storyType: 'feature', points })
		expect(status(await create('4'))).toBe(200)
		expect(status(await create('3'))).toBe(400)

		await save('owner', { pointScale: 'fibonacci' })
		expect((await board()).project.pointValues).toEqual([0, 1, 2, 3, 5, 8])
		expect(status(await create('3'))).toBe(200)
		expect(status(await create('4'))).toBe(400)
		const four = await prisma.story.findFirstOrThrow({ where: { projectId, title: 'P4' } })
		expect(four.points).toBe(4)

		const refused = await boardWrite({ type: 'update', storyId: four.id, points: '4' })
		expect(status(refused)).toBe(400)
		expect(status(await boardWrite({ type: 'update', storyId: four.id, points: '0' }))).toBe(200)
		expect(status(await boardWrite({ type: 'update', storyId: four.id, points: '' }))).toBe(200)
		expect((await prisma.story.findUniqueOrThrow({ where: { id: four.id } })).points).toBeNull()
	})
})

describe('bugs and chores', () => {
	it('carry no points and no velocity until they are estimated', async () => {
		await acceptedStory(4, new Date(started.getTime() + 15 * DAY))
		await acceptedStory(8, new Date(started.getTime() + 15 * DAY), 'bug')
		const velocityOf = async () => (await board()).project.computedVelocity
		const burnupAccepted = async () => {
			const response = await burnupLoader({ request: request('/burnup', 'owner'), params: { projectId }, context })
			const body: { burnup: Array<{ accepted: number }> } = await response.json()
			return body.burnup.at(-1)?.accepted
		}
		expect(await velocityOf()).toBe(4)
		expect(await burnupAccepted()).toBe(4)
		expect(status(await boardWrite({ type: 'create', title: 'Bug', storyType: 'bug', points: '2' }))).toBe(400)

		await save('owner', { estimateBugsAndChores: true })
		expect(await velocityOf()).toBe(12)
		expect(await burnupAccepted()).toBe(12)
		expect(status(await boardWrite({ type: 'create', title: 'Bug', storyType: 'bug', points: '2' }))).toBe(200)
	})

	it("leaves a bug's saved points off its card while the setting is off", async () => {
		const row = { projectId, state: 'unstarted', iteration: 4 }
		await prisma.story.createMany({
			data: [
				{ ...row, number: 1, title: 'Feature', type: 'feature', points: 4 },
				{ ...row, number: 2, title: 'Bug', type: 'bug', points: 8 },
			],
		})
		const bugOn = (data: Awaited<ReturnType<typeof board>>) => data.currentStories.find(s => s.title === 'Bug')?.points
		expect(bugOn(await board())).toBeNull()

		// Turning it on brings the saved estimate back
		await save('owner', { estimateBugsAndChores: true })
		expect(bugOn(await board())).toBe(8)
	})

	it('drops the estimate when a feature becomes a bug that takes none', async () => {
		await boardWrite({ type: 'create', title: 'Feature', storyType: 'feature', points: '8' })
		const story = await prisma.story.findFirstOrThrow({ where: { projectId, title: 'Feature' } })
		expect(status(await boardWrite({ type: 'update', storyId: story.id, storyType: 'bug' }))).toBe(200)
		expect((await prisma.story.findUniqueOrThrow({ where: { id: story.id } })).points).toBeNull()
	})
})

describe('velocity', () => {
	it('averages the saved window and starts from the saved initial velocity', async () => {
		await save('owner', { initialVelocity: 6, velocityWindow: 1 })
		expect((await board()).project).toMatchObject({ computedVelocity: 6, velocity: 6, velocityWindow: 1 })
		await acceptedStory(8, new Date(started.getTime() + 1 * DAY))
		await acceptedStory(2, new Date(started.getTime() + 15 * DAY))
		expect((await board()).project.computedVelocity).toBe(2)
		await save('owner', { velocityWindow: 3 })
		expect((await board()).project.computedVelocity).toBe(3) // (8 + 0 + 2) / 3
	})

	it('refuses values out of range', async () => {
		for (const bad of [{ initialVelocity: 0 }, { velocityWindow: 5 }, { startWeekday: 7 }, { name: '  ' }]) {
			expect(status(await save('owner', bad)), JSON.stringify(bad)).toBe(400)
		}
	})
})

describe('delete project', () => {
	const remove = (confirmName: string) =>
		settle(() =>
			settingsAction({ request: request('/settings', 'owner', { type: 'delete', confirmName }), params: { projectId }, context }),
		)

	it('needs the exact name, then removes the project and its stories', async () => {
		await acceptedStory(2, new Date())
		expect(status(await remove('acme'))).toBe(400)
		expect(await prisma.project.count({ where: { id: projectId } })).toBe(1)

		const gone = await remove('Acme')
		expect(gone instanceof Response && gone.headers.get('Location')).toBe('/tracker?list')
		expect(await prisma.project.count({ where: { id: projectId } })).toBe(0)
		expect(await prisma.story.count({ where: { projectId } })).toBe(0)
		expect(status(await settle(() => boardLoader({ request: request('', 'owner'), params: { projectId }, context })))).toBe(404)
	})
})

describe('migration 0020', () => {
	it('keeps estimating bugs and chores where a project already did, and leaves every other project on the defaults', async () => {
		const { db, dispose: disposeRaw } = await createEmptyDb()
		await applyMigrations(
			db,
			MIGRATION_FILES.filter(f => f < '0020'),
		)
		const now = new Date().toISOString()
		await db.batch([
			db.prepare(`INSERT INTO "User" (id, email, password, updatedAt) VALUES ('u1', 'a@example.com', 'x', ?)`).bind(now),
			db
				.prepare(
					`INSERT INTO "Project" (id, name, userId, updatedAt) VALUES ('p1', 'Points on bugs', 'u1', ?), ('p2', 'Plain', 'u1', ?)`,
				)
				.bind(now, now),
			db
				.prepare(
					`INSERT INTO "Story" (id, number, projectId, title, type, points, updatedAt) VALUES ('s1', 1, 'p1', 'A', 'bug', 2, ?), ('s2', 1, 'p2', 'B', 'feature', 2, ?), ('s3', 2, 'p2', 'C', 'chore', NULL, ?)`,
				)
				.bind(now, now, now),
		])
		await applyMigrations(
			db,
			MIGRATION_FILES.filter(f => f >= '0020'),
		)
		const raw = new PrismaClient({ adapter: new PrismaD1(db) })
		try {
			const rows = await raw.project.findMany({
				orderBy: { id: 'asc' },
				select: { pointScale: true, velocityWindow: true, estimateBugsAndChores: true, iterationSchedule: true },
			})
			expect(rows).toEqual([
				{ pointScale: 'powers', velocityWindow: 3, estimateBugsAndChores: true, iterationSchedule: null },
				{ pointScale: 'powers', velocityWindow: 3, estimateBugsAndChores: false, iterationSchedule: null },
			])
			expect(await raw.story.count()).toBe(3)
		} finally {
			await raw.$disconnect()
			await disposeRaw()
		}
	})
})
