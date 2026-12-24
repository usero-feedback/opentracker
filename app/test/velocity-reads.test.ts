// The board reads only the accepts its velocity averages. These hold it to the numbers every accepted story gives
import { PrismaD1 } from '@prisma/adapter-d1'
import { PrismaClient, type Prisma } from '@prisma/client'
import type { LoaderFunctionArgs } from 'react-router'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { loader as boardLoader } from '~/routes/tracker.$projectId'
import { loader as burnupLoader } from '~/routes/tracker.$projectId_.burnup'
import { burnupSeries } from '~/utils/burn'
import { acceptedThisIteration, planIterations } from '~/utils/iteration-planning'
import {
	acceptedPointsByIteration,
	computeVelocity,
	fixedCalendar,
	iterationNumberAt,
	iterationStartDate,
	replanCalendar,
	reportedIterations,
	type IterationCalendar,
} from '~/utils/iterations'
import { countedPoints, projectCalendar, serializeSchedule } from '~/utils/project-settings'
import { loadPlan } from '~/utils/projected-dates.server'
import { projectVelocities, VELOCITY_PROJECT_SELECT } from '~/utils/velocity.server'
import { sessionCookie, testContext } from './context'
import { createTestDb, rowReadingClient } from './d1'
import { createFarDb } from './far-db'

const DAY = 24 * 60 * 60 * 1000
const NOW = new Date('2026-12-16T15:30:00Z')
const daysAgo = (days: number) => new Date(NOW.getTime() - days * DAY)

interface Accept {
	/** Days ago; undated ones have only a last change then */
	ago: number
	undated?: boolean
	type?: string
	points?: number | null
}
interface Shape extends Partial<Prisma.ProjectUncheckedCreateInput> {
	age: number
	accepts: Accept[]
	/** Settings changes, oldest first */
	changes?: Array<{ ago: number; length: number; weekday: number }>
}

const every = (step: number, from: number, to: number, accept: Partial<Accept> = {}): Accept[] =>
	Array.from({ length: Math.floor((to - from) / step) + 1 }, (_, i) => ({ ago: from + i * step, points: (i % 4) + 1, ...accept }))

const SHAPES: Record<string, Shape> = {
	empty: { age: 40, accepts: [] },
	'made today': { age: 0, accepts: [{ ago: 0, points: 3 }] },
	'in its second iteration': { age: 9, accepts: every(2, 0, 9) },
	'old and steady': { age: 400, accepts: every(2, 0, 398) },
	'old, with nothing lately': { age: 400, accepts: every(3, 60, 390) },
	'only this iteration, after a long quiet': { age: 400, accepts: [{ ago: 0, points: 5 }, ...every(9, 200, 390)] },
	'only this iteration, ever': { age: 100, accepts: [{ ago: 0, points: 5 }] },
	'a quiet start to the window, with accepts before': { age: 200, accepts: [{ ago: 8, points: 8 }, ...every(7, 60, 190)] },
	'a quiet start to the window, with none before': { age: 200, accepts: [{ ago: 8, points: 8 }] },
	'a quiet start, and before it only undated ones': {
		age: 200,
		accepts: [
			{ ago: 8, points: 8 },
			{ ago: 100, points: 2, undated: true },
		],
	},
	'a quiet start, set by hand': {
		age: 200,
		velocityOverride: 12,
		accepts: [
			{ ago: 8, points: 8 },
			{ ago: 90, points: 1 },
		],
	},
	'set by hand to 0': { age: 100, velocityOverride: 0, accepts: every(3, 0, 90) },
	'nothing dated': { age: 100, accepts: every(4, 0, 98, { undated: true }) },
	'imported from before its start': { age: 60, accepts: [...every(5, 70, 400), { ago: 8, points: 6 }, { ago: 50, points: 2 }] },
	'imported, with none of its own': { age: 60, accepts: every(5, 70, 400) },
	'a quiet start, with undated ones from before the project': {
		age: 60,
		accepts: [
			{ ago: 8, points: 9 },
			{ ago: 45, points: 1 },
			{ ago: 90, points: 4, undated: true },
		],
	},
	'bugs and chores not counted': {
		age: 90,
		accepts: [...every(3, 0, 80, { type: 'bug' }), ...every(8, 2, 80), ...every(9, 1, 80, { type: 'chore' })],
	},
	'bugs and chores counted': {
		age: 90,
		estimateBugsAndChores: true,
		accepts: [...every(3, 0, 80, { type: 'bug' }), ...every(8, 2, 80), ...every(9, 1, 80, { type: 'chore' })],
	},
	'first accept a release, then one without points': {
		age: 90,
		accepts: [
			{ ago: 80, type: 'release', points: null },
			{ ago: 65, points: null },
			{ ago: 20, points: 3 },
		],
	},
	'averages one iteration': { age: 90, velocityWindow: 1, accepts: every(4, 0, 88) },
	'averages four, in month-long iterations': { age: 400, velocityWindow: 4, iterationLength: 28, accepts: every(6, 0, 390) },
	'made longer, on another weekday': {
		age: 200,
		accepts: every(3, 0, 199),
		changes: [{ ago: 30, length: 14, weekday: 3 }],
	},
	'changed in its first iteration, with an import': {
		age: 60,
		accepts: [...every(4, 0, 59), ...every(6, 61, 200)],
		changes: [{ ago: 58, length: 21, weekday: 5 }],
	},
	'changed three times, quiet at the start of the window': {
		age: 300,
		accepts: [
			{ ago: 12, points: 7 },
			{ ago: 250, points: 2 },
		],
		changes: [
			{ ago: 200, length: 14, weekday: 1 },
			{ ago: 120, length: 28, weekday: 0 },
			{ ago: 40, length: 7, weekday: 4 },
		],
	},
	'more than ten years of it': { age: 4000, accepts: every(40, 0, 3990) },
}

// The same shapes every run
function randomShapes(count: number): Record<string, Shape> {
	let seed = 20261224
	const random = () => {
		seed = (seed * 1103515245 + 12345) % 2 ** 31
		return seed / 2 ** 31
	}
	const upTo = (n: number) => Math.floor(random() * n)
	const pick = <T>(items: readonly T[]) => items[upTo(items.length)]
	const types = ['feature', 'feature', 'feature', 'bug', 'chore', 'release']
	return Object.fromEntries(
		Array.from({ length: count }, (_, i): [string, Shape] => {
			const age = pick([3, 12, 30, 60, 120, 300])
			const type = () => pick(types)
			const accepts = Array.from({ length: pick([1, 2, 3, 6, 20]) }, (): Accept => {
				const kind = type()
				return {
					ago: random() * age * 1.3,
					undated: random() < 0.2,
					type: kind,
					points: kind === 'release' ? null : pick([null, 0, 1, 2, 3, 5, 8]),
				}
			})
			const changes = Array.from({ length: upTo(3) }, () => ({
				ago: upTo(age),
				length: pick([1, 7, 10, 14, 28]),
				weekday: upTo(7),
			})).sort((a, b) => b.ago - a.ago)
			return [
				`random ${i}`,
				{
					age,
					accepts,
					changes,
					iterationLength: pick([7, 7, 14, 21, 5]),
					velocityWindow: pick([1, 2, 3, 4]),
					velocityOverride: pick([null, null, null, 0, 9]),
					estimateBugsAndChores: random() < 0.5,
				},
			]
		}),
	)
}

const shapes = { ...SHAPES, ...randomShapes(120) }
const far = createFarDb()
const prisma = new PrismaClient({ adapter: new PrismaD1(far.db as unknown as ConstructorParameters<typeof PrismaD1>[0]) })
let cookie: string

function calendarOf({ age, iterationLength = 7, changes = [] }: Shape): IterationCalendar {
	return changes.reduce(
		(calendar, { ago, length, weekday }) => replanCalendar(calendar, daysAgo(ago), length, weekday),
		fixedCalendar(daysAgo(age), iterationLength),
	)
}

beforeAll(async () => {
	// Only the clock: far-db waits on real timers
	vi.useFakeTimers({ toFake: ['Date'], now: NOW })
	const user = await prisma.user.create({ data: { email: 'ann@example.com', password: 'x' } })
	cookie = await sessionCookie(testContext(far.db), user)
	for (const [name, shape] of Object.entries(shapes)) {
		const { age, accepts, changes: _, ...fields } = shape
		const calendar = calendarOf(shape)
		await prisma.project.create({
			data: {
				id: name,
				name,
				userId: user.id,
				createdAt: daysAgo(age),
				velocity: 10,
				nextStoryNumber: 1000,
				...fields,
				iterationLength: calendar[calendar.length - 1].length,
				iterationSchedule: serializeSchedule(calendar),
				members: { create: { userId: user.id, role: 'owner' } },
			},
		})
		const rows = accepts.map(({ ago, undated = false, type = 'feature', points = null }, i) => ({
			projectId: name,
			number: i + 1,
			title: `Story ${i + 1}`,
			type,
			state: 'accepted',
			points,
			createdAt: daysAgo(Math.min(age, ago + 3)),
			acceptedAt: undated ? null : daysAgo(ago),
			// A dated one was edited since, which must count for nothing
			updatedAt: undated ? daysAgo(ago) : NOW,
		}))
		const others = ['unstarted', 'started', 'unscheduled', 'closed'].map((state, i) => ({
			projectId: name,
			number: rows.length + i + 1,
			title: state,
			type: 'feature',
			state,
			points: 3,
		}))
		const all = [...rows, ...others]
		for (let i = 0; i < all.length; i += 50) await prisma.story.createMany({ data: all.slice(i, i + 50) })
	}
})

afterAll(async () => {
	vi.useRealTimers()
	await prisma.$disconnect()
	far.close()
})

const argsFor = (projectId: string, path: string) =>
	({
		request: new Request(`http://localhost/tracker/${encodeURIComponent(projectId)}${path}`, { headers: { Cookie: cookie } }),
		context: testContext(far.db),
		params: { projectId },
	}) as unknown as LoaderFunctionArgs

/** The numbers as the board worked them out when it read every accepted story. */
async function fromEveryAccept(projectId: string) {
	const project = await prisma.project.findUniqueOrThrow({ where: { id: projectId }, select: VELOCITY_PROJECT_SELECT })
	const stories = await prisma.story.findMany({ where: { projectId, state: { notIn: ['unscheduled', 'closed'] } } })
	const rows = stories.filter(s => s.state === 'accepted')
	const accepted = rows.map(row => ({ points: countedPoints(row, project), acceptedAt: row.acceptedAt ?? row.updatedAt }))
	const calendar = projectCalendar(project)
	const current = iterationNumberAt(calendar, NOW)
	const computed = computeVelocity(accepted, {
		calendar,
		now: NOW,
		initialVelocity: project.velocity,
		window: project.velocityWindow,
	})
	const byIteration = acceptedPointsByIteration(accepted, calendar)
	const first = Math.min(current, ...byIteration.keys())
	return {
		project,
		calendar,
		computed,
		velocity: project.velocityOverride ?? computed,
		doneCount: rows.length,
		pointsNow: byIteration.get(current) ?? 0,
		bars: (accepted.length > 0 ? reportedIterations(first, current) : []).map(iteration => ({
			iteration,
			points: byIteration.get(iteration) ?? 0,
		})),
		burnup: burnupSeries(
			stories
				.filter(s => s.points !== null && s.type !== 'release')
				.map(s => ({
					points: countedPoints(s, project),
					createdAt: s.createdAt,
					acceptedAt: s.state === 'accepted' ? (s.acceptedAt ?? s.updatedAt) : null,
				})),
			{ calendar, now: NOW },
		),
	}
}

describe('the numbers from every accepted story', () => {
	it.each(Object.keys(shapes))('%s', async projectId => {
		const old = await fromEveryAccept(projectId)
		const [board, done, report, plan, velocities] = await Promise.all([
			boardLoader(argsFor(projectId, '')),
			boardLoader(argsFor(projectId, '?view=done')),
			burnupLoader(argsFor(projectId, '/burnup')).then(response => response.json()),
			loadPlan(prisma, projectId),
			projectVelocities(prisma, [old.project], NOW),
		])
		for (const { data } of [board, done]) {
			expect(data.project).toMatchObject({ velocity: old.velocity, computedVelocity: old.computed, calendar: old.calendar })
			// What the report shows before its bars are here is what they will need
			expect(data.project.measured).toBe(old.bars.length > 1)
			expect(data.stats.doneCount).toBe(old.doneCount)
			// The report's current iteration, before its bars are here
			const now = acceptedThisIteration(data.doneStories ?? data.acceptedStories, old.calendar)
			expect(now.reduce((sum, s) => sum + (s.points ?? 0), 0)).toBe(old.pointsNow)
		}
		expect(report).toEqual({ bars: old.bars, burnup: old.burnup, release: null })
		expect(velocities.get(projectId)).toBe(old.velocity)
		expect(plan.options.velocity).toBe(old.velocity)
		const [current] = planIterations(plan.stories, plan.accepted, plan.options)
		expect(current.acceptedPoints).toBe(old.pointsNow)
	})

	it('for many projects read together', async () => {
		const olds = await Promise.all(Object.keys(shapes).map(fromEveryAccept))
		const together = await projectVelocities(
			prisma,
			olds.map(old => old.project),
			NOW,
		)
		expect(Object.fromEntries(together)).toEqual(Object.fromEntries(olds.map(old => [old.project.id, old.velocity])))
	})

	it('puts each kind of project to the test', () => {
		const calendars = Object.values(shapes).map(calendarOf)
		expect(calendars.filter(c => c.length > 1).length).toBeGreaterThan(20)
		for (const calendar of calendars) expect(iterationStartDate(calendar, 1).getTime()).toBeLessThanOrEqual(NOW.getTime())
	})
})

it('a tab from before the bars moved still gets the field it can’t draw without', async () => {
	expect((await boardLoader(argsFor('old and steady', ''))).data.velocityData).toEqual([])
})

it('a board of 2,000 stories reads a fraction of its accepted ones', async () => {
	const test = await createTestDb()
	try {
		const user = await test.prisma.user.create({ data: { email: 'big@example.com', password: 'x' } })
		const project = await test.prisma.project.create({
			data: { name: 'Big', userId: user.id, createdAt: daysAgo(400), members: { create: { userId: user.id, role: 'owner' } } },
			select: VELOCITY_PROJECT_SELECT,
		})
		for (let i = 0; i < 2000; i += 50)
			await test.prisma.story.createMany({
				data: Array.from({ length: 50 }, (_, j) => i + j).map(n => ({
					projectId: project.id,
					number: n + 1,
					title: `Story ${n}`,
					type: 'feature',
					state: n % 10 ? 'accepted' : 'unstarted',
					points: n % 4,
					position: n,
					acceptedAt: n % 10 ? daysAgo((n * 380) / 2000) : null,
				})),
			})
		const context = testContext(test.db)
		const headers = { Cookie: await sessionCookie(context, user) }
		const load = async (path: string) => {
			const { db, rows, returned } = rowReadingClient(test.db)
			const request = new Request(`http://localhost/tracker/${project.id}${path}`, { headers })
			const args = { request, context: testContext(db), params: { projectId: project.id } } as unknown as LoaderFunctionArgs
			await (path === '/burnup' ? burnupLoader(args) : boardLoader(args))
			return { read: rows(), returned: returned() }
		}
		const seen = { board: await load(''), done: await load('?view=done'), report: await load('/burnup') }
		if (process.env.TRIPS) console.log(seen)
		// 1,800 accepted: the count goes through their index entries, and answers with one number
		expect(seen.board.returned).toBeLessThan(700)
	} finally {
		await test.dispose()
	}
}, 60_000)
