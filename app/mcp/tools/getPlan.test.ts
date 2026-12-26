import { PrismaD1 } from '@prisma/adapter-d1'
import { Prisma, PrismaClient } from '@prisma/client'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { z } from 'zod'
import { loader } from '~/routes/tracker.$projectId'
import { sessionCookie, testContext } from '~/test/context'
import { createTestDb } from '~/test/d1'
import { errorOf, mcpContext, okOf, runTool } from '~/test/mcp'
import { acceptedThisIteration, planIterations, projectedDates } from '~/utils/iteration-planning'
import type { McpContext } from '../types'
import { getPlan } from './getPlan'
import { getStory } from './getStory'
import { listProjects } from './listProjects'
import { listStories } from './listStories'

const PlanStory = z.object({
	id: z.string(),
	number: z.number(),
	title: z.string(),
	type: z.string(),
	state: z.string(),
	points: z.number().nullable(),
	owners: z.array(z.string()),
	blockedReason: z.string().nullable(),
})
const Iteration = z.object({
	number: z.number(),
	startDate: z.string(),
	endDate: z.string(),
	capacity: z.number(),
	points: z.number(),
	acceptedPoints: z.number(),
	storyCount: z.number(),
	stories: z.array(PlanStory),
})
// Strict, so a description that slips in fails
const Plan = z.strictObject({
	velocity: z.number(),
	iterationLengthDays: z.number(),
	currentIteration: Iteration.strict(),
	futureIterations: z.array(Iteration.strict()),
	releases: z.array(
		z.object({
			id: z.string(),
			title: z.string(),
			state: z.string(),
			deadline: z.string().nullable(),
			projectedDate: z.string().nullable(),
			late: z.boolean().nullable(),
			daysLate: z.number().nullable(),
		}),
	),
	unestimated: z.object({ count: z.number(), stories: z.array(z.object({ id: z.string(), title: z.string() })) }),
	notShown: z.array(z.string()),
})
const Projects = z.object({
	projects: z.array(z.object({ id: z.string(), velocity: z.number(), initialVelocity: z.number() })),
})
const Listed = z.object({ stories: z.array(z.object({ id: z.string(), projectedDate: z.string().nullable() })) })

const DAY_MS = 24 * 60 * 60 * 1000
const dayFromNow = (days: number) => new Date(Date.now() + days * DAY_MS).toISOString().slice(0, 10)

let db: Awaited<ReturnType<typeof createTestDb>>
let prisma: PrismaClient
let me: McpContext

beforeAll(async () => {
	db = await createTestDb()
	prisma = db.prisma
	me = await mcpContext(prisma, await prisma.user.create({ data: { email: 'me@example.com', password: 'x' } }))
})

afterAll(async () => {
	await prisma.$disconnect()
	await db.dispose()
})

type StoryFields = Partial<Omit<Prisma.StoryCreateManyInput, 'projectId' | 'number'>>

/** A project of mine and its stories, unstarted features in the order given unless they say otherwise. */
async function project(fields: Partial<Prisma.ProjectUncheckedCreateInput>, stories: StoryFields[]) {
	const { id: projectId } = await prisma.project.create({
		data: { name: 'Plan', userId: me.user.id, members: { create: { userId: me.user.id, role: 'owner' } }, ...fields },
	})
	await prisma.story.createMany({
		data: stories.map((story, i) => ({
			projectId,
			number: i + 1,
			position: i,
			title: `Story ${i + 1}`,
			type: 'feature',
			state: 'unstarted',
			...story,
		})),
	})
	return projectId
}

const plan = async (projectId: string, args: Record<string, unknown> = {}, ctx = me) =>
	Plan.parse(okOf(await runTool(getPlan, { projectId, ...args }, ctx)))
const titles = (iteration: { stories: Array<{ title: string }> }) => iteration.stories.map(s => s.title)

describe('get_plan', () => {
	it('fills iterations to the velocity in board order and holds each release against its deadline', async () => {
		const projectId = await project({ velocity: 8 }, [
			{ title: 'Search', points: 5 },
			{ title: 'Doing', points: 2, state: 'started' },
			{ title: 'Shipped', points: 1, state: 'accepted', acceptedAt: new Date() },
			{ title: 'Beta', type: 'release', deadline: dayFromNow(6) },
			{ title: 'Billing', points: 5 },
			{ title: 'Launch', type: 'release', deadline: dayFromNow(10) },
		])
		const { currentIteration, futureIterations, releases, ...rest } = await plan(projectId)
		expect(currentIteration).toMatchObject({
			number: 1,
			startDate: dayFromNow(0),
			endDate: dayFromNow(6),
			capacity: 8,
			points: 8,
			acceptedPoints: 1,
			storyCount: 3,
		})
		expect(titles(currentIteration)).toEqual(['Doing', 'Search', 'Beta'])
		expect(futureIterations).toMatchObject([{ number: 2, startDate: dayFromNow(7), endDate: dayFromNow(13), points: 5 }])
		expect(titles(futureIterations[0])).toEqual(['Billing', 'Launch'])
		expect(releases).toMatchObject([
			{ title: 'Beta', projectedDate: dayFromNow(6), late: false, daysLate: 0 },
			{ title: 'Launch', projectedDate: dayFromNow(13), late: true, daysLate: 3 },
		])
		expect(rest).toEqual({ velocity: 8, iterationLengthDays: 7, unestimated: { count: 0, stories: [] }, notShown: [] })
	})

	it('gives an empty project its current iteration and nothing else', async () => {
		const result = await plan(await project({ velocity: 10, iterationLength: 14 }, []))
		expect(result).toEqual({
			velocity: 10,
			iterationLengthDays: 14,
			currentIteration: {
				number: 1,
				startDate: dayFromNow(0),
				endDate: dayFromNow(13),
				capacity: 10,
				points: 0,
				acceptedPoints: 0,
				storyCount: 0,
				stories: [],
			},
			futureIterations: [],
			releases: [],
			unestimated: { count: 0, stories: [] },
			notShown: [],
		})
	})

	it('at velocity 0 gives every pointed story an iteration of its own', async () => {
		const result = await plan(await project({ velocityOverride: 0 }, [{ points: 1 }, { points: 0 }, { points: 2 }]))
		expect(result.velocity).toBe(0)
		expect([result.currentIteration, ...result.futureIterations].map(i => [i.capacity, i.points, i.storyCount])).toEqual([
			[0, 1, 2],
			[0, 2, 1],
		])
	})

	it('dates a release without a deadline, leaves an icebox one undated and an accepted one out', async () => {
		const projectId = await project({ velocity: 4 }, [
			{ title: 'No deadline', type: 'release' },
			{ title: 'Someday', type: 'release', state: 'unscheduled', deadline: '2020-01-01' },
			{ title: 'Out', type: 'release', state: 'accepted', acceptedAt: new Date(), deadline: '2020-01-01' },
		])
		const { releases } = await plan(projectId)
		expect(releases).toMatchObject([
			{ title: 'No deadline', deadline: null, projectedDate: dayFromNow(6), late: null, daysLate: null },
			{ title: 'Someday', state: 'unscheduled', deadline: '2020-01-01', projectedDate: null, late: null, daysLate: null },
		])
	})

	it('cannot tell whether a release is late against a saved deadline that is no real date', async () => {
		const deadlines = ['2026-13-01', '2020-02-31']
		const { releases } = await plan(
			await project(
				{},
				deadlines.map(deadline => ({ type: 'release', deadline })),
			),
		)
		const unknown = { projectedDate: dayFromNow(6), late: null, daysLate: null }
		expect(releases).toMatchObject(deadlines.map(deadline => ({ deadline, ...unknown })))
	})

	it('puts a story bigger than the velocity in an iteration of its own, over capacity', async () => {
		const result = await plan(await project({ velocity: 5 }, [{ points: 2 }, { points: 8 }, { points: 1 }]))
		expect(result.futureIterations.map(i => [i.capacity, i.points, i.storyCount])).toEqual([
			[5, 8, 1],
			[5, 1, 1],
		])
	})

	it('plans a blocked story where it stands and says why it is blocked', async () => {
		const { currentIteration } = await plan(await project({}, [{ points: 2, blockedReason: 'Waiting on keys' }, { points: 1 }]))
		expect(currentIteration.stories.map(s => s.blockedReason)).toEqual(['Waiting on keys', null])
		expect(currentIteration.points).toBe(3)
	})

	it('counts bugs and chores only when the project estimates them', async () => {
		const stories: StoryFields[] = [
			{ title: 'Pointed bug', type: 'bug', points: 8 },
			{ title: 'Chore', type: 'chore' },
			{ title: 'Feature' },
			{ title: 'Release', type: 'release' },
			{ title: 'Iced', state: 'unscheduled' },
		]
		const off = await plan(await project({ velocity: 10 }, stories))
		expect(off.currentIteration).toMatchObject({ points: 0, stories: [{ title: 'Pointed bug', points: null }, {}, {}, {}] })
		expect(off.unestimated).toMatchObject({ count: 1, stories: [{ title: 'Feature' }] })
		const on = await plan(await project({ velocity: 10, estimateBugsAndChores: true }, stories))
		expect(on.currentIteration.points).toBe(8)
		expect(on.unestimated).toMatchObject({ count: 2, stories: [{ title: 'Chore' }, { title: 'Feature' }] })
	})

	it('lets a viewer read it, with owners as emails, and hides the project from anyone else', async () => {
		const [viewer, stranger] = await Promise.all(
			['viewer', 'stranger'].map(async name =>
				mcpContext(prisma, await prisma.user.create({ data: { email: `${name}@example.com`, password: 'x' } })),
			),
		)
		const projectId = await project({}, [{ points: 1 }])
		const { id: storyId } = await prisma.story.findFirstOrThrow({ where: { projectId } })
		await prisma.storyOwner.create({ data: { storyId, userId: me.user.id } })
		await prisma.projectMember.create({ data: { projectId, userId: viewer.user.id, role: 'viewer' } })
		expect((await plan(projectId, {}, viewer)).currentIteration.stories[0].owners).toEqual(['me@example.com'])
		expect(errorOf(await runTool(getPlan, { projectId }, stranger))).toContain('not found for this API key')
	})
})

describe('get_plan and the board', () => {
	// Two months of history, so velocity is an average and the current iteration is well into the calendar
	const createdAt = new Date(Date.now() - 60 * DAY_MS)
	const states = [
		'started',
		'finished',
		'delivered',
		'rejected',
		'unstarted',
		'unstarted',
		'unstarted',
		'unstarted',
		'unscheduled',
	]
	const types = ['feature', 'feature', 'bug', 'feature', 'chore', 'feature', 'release']
	const scale = [3, 1, null, 8, 2, 0, 5]
	const stories: StoryFields[] = [
		...Array.from({ length: 80 }, (_, i): StoryFields => {
			const type = types[i % types.length]
			return {
				type,
				state: states[(i * 5) % states.length],
				points: type === 'release' ? null : scale[(i * 3) % scale.length],
				// Ties and an order unlike the numbers
				position: (i * 37) % 60,
				deadline: type === 'release' ? dayFromNow(i) : null,
			}
		}),
		...Array.from(
			{ length: 30 },
			(_, i): StoryFields => ({
				type: types[i % 5],
				state: 'accepted',
				points: scale[i % scale.length],
				acceptedAt: new Date(Date.now() - i * 2 * DAY_MS),
			}),
		),
		// Rows from before accepts were dated count from their last change
		{ state: 'accepted', points: 2 },
		{ state: 'accepted', points: 8, updatedAt: new Date(Date.now() - 40 * DAY_MS) },
	]

	const settings: Array<[string, Partial<Prisma.ProjectUncheckedCreateInput>]> = [
		['the average velocity', {}],
		['a velocity set by hand', { velocityOverride: 9 }],
		['velocity 0', { velocityOverride: 0 }],
		['bugs and chores estimated', { estimateBugsAndChores: true, velocityWindow: 2 }],
		['longer iterations', { iterationLength: 14 }],
	]
	it.each(settings)('agree on every iteration and date with %s', async (_, fields) => {
		const projectId = await project({ createdAt, ...fields }, stories)
		const context = testContext(db.db)
		const headers = { Cookie: await sessionCookie(context, me.user) }
		const load = async (search: string) => {
			const request = new Request(`http://localhost/tracker/${projectId}${search}`, { headers })
			return (await loader({ request, params: { projectId }, context })).data
		}
		const [board, withDone] = await Promise.all([load(''), load('?view=done')])
		// The calls the board component makes with what it loaded
		const { velocity, calendar, iterationLength } = board.project
		const planOf = ({ currentStories, acceptedStories, doneStories }: typeof board) =>
			planIterations(currentStories, acceptedThisIteration(doneStories ?? acceptedStories, calendar), { velocity, calendar })
		const iterations = planOf(board)
		expect(withDone.doneStories?.length).toBeGreaterThan(board.acceptedStories.length)
		expect(planOf(withDone)).toEqual(iterations)
		const dates = projectedDates(iterations)
		const day = (date: Date | undefined) => date?.toISOString().slice(0, 10) ?? null

		const result = await plan(projectId, { futureIterations: 26 })
		expect(result.notShown.filter(note => !note.startsWith('Unestimated'))).toEqual([])
		expect(result).toMatchObject({ velocity, iterationLengthDays: iterationLength })
		expect(iterations[0].acceptedPoints).toBeGreaterThan(0)
		const { projects } = Projects.parse(okOf(await runTool(listProjects, {}, me)))
		expect(projects.find(p => p.id === projectId)).toEqual({ id: projectId, velocity, initialVelocity: 10 })
		expect(
			[result.currentIteration, ...result.futureIterations].map(({ capacity, storyCount, stories: listed, ...rest }) => ({
				...rest,
				stories: listed.map(s => [s.id, s.points]),
			})),
		).toEqual(
			iterations.map(i => ({
				number: i.index,
				startDate: day(i.startDate),
				endDate: day(i.endDate),
				points: i.totalPoints,
				acceptedPoints: i.acceptedPoints,
				stories: i.stories.map(s => [s.id, s.points]),
			})),
		)

		const listed = Listed.parse(okOf(await runTool(listStories, { projectId, type: 'release' }, me))).stories
		expect(listed.length).toBeGreaterThan(5)
		expect(result.releases.map(r => [r.id, r.projectedDate])).toEqual(listed.map(s => [s.id, s.projectedDate]))
		expect(result.releases.map(r => r.projectedDate)).toEqual(listed.map(s => day(dates.get(s.id))))
		const last = result.releases.filter(r => r.projectedDate !== null).at(-1)
		const single = okOf(await runTool(getStory, { projectId, storyId: last?.id }, me))
		expect(single.projectedDate).toBe(last?.projectedDate)
	})
})

describe('get_plan on a big project', () => {
	it('stays small, in a fixed number of reads, and says how to read the rest', async () => {
		const long = 'A long title that says the same thing over and over again. '.repeat(8)
		const projectId = await project(
			{ velocity: 10 },
			Array.from({ length: 3000 }, (_, i) => ({
				title: `${i} ${long}`,
				description: 'Not for the plan. '.repeat(20),
				blockedReason: long,
				type: i % 40 === 39 ? 'release' : 'feature',
				points: i % 40 === 39 || i % 20 === 5 ? null : 2,
			})),
		)

		let reads = 0
		const counting = new PrismaClient({ adapter: new PrismaD1(db.db), log: [{ emit: 'event', level: 'query' }] })
		counting.$on('query', () => reads++)
		const ctx = { ...me, prisma: counting }
		const result = okOf(await runTool(getPlan, { projectId }, ctx))
		const most = okOf(await runTool(getPlan, { projectId, futureIterations: 26 }, ctx))
		await counting.$disconnect()
		// As the server prints it, every title and reason at its longest
		const size = (value: unknown) => JSON.stringify(value, null, 2).length
		expect(size(result)).toBeLessThan(30_000)
		expect(size(most)).toBeLessThan(70_000)
		expect(reads).toBeLessThanOrEqual(23)
		expect(JSON.stringify(most)).not.toContain('Not for the plan')

		const { currentIteration, futureIterations, releases, unestimated, notShown } = Plan.parse(most)
		const listed = [currentIteration, ...futureIterations].flatMap(i => i.stories)
		expect(listed).toHaveLength(100)
		expect(futureIterations).toHaveLength(26)
		// Past the cap an iteration still has its dates and totals
		expect(futureIterations[25]).toMatchObject({ points: 10, stories: [] })
		expect(futureIterations[25].storyCount).toBeGreaterThan(0)
		expect(releases).toHaveLength(25)
		expect(releases[24].projectedDate).not.toBeNull()
		expect(unestimated).toMatchObject({ count: 150 })
		expect(unestimated.stories).toHaveLength(10)
		expect(listed[0].title).toHaveLength(121)
		expect(notShown).toHaveLength(4)

		// The offsets it gives carry on where the lists stop
		const all = await prisma.story.findMany({
			where: { projectId },
			orderBy: { position: 'asc' },
			select: { id: true, type: true },
		})
		const next = async (args: Record<string, unknown>) =>
			Listed.parse(okOf(await runTool(listStories, { projectId, limit: 1, ...args }, me))).stories[0].id
		expect(notShown[1]).toContain('2900 of 3000')
		expect(notShown[1]).toContain('offset 100,')
		expect(await next({ offset: 100 })).toBe(all[100].id)
		expect(notShown[2]).toContain('offset 25.')
		expect(await next({ type: 'release', offset: 25 })).toBe(all.filter(s => s.type === 'release')[25].id)
	}, 60_000)

	it('stays small by default when nothing is estimated and everything lands in the current iteration', async () => {
		const long = 'A long title that says the same thing over and over again. '.repeat(8)
		const projectId = await project({ velocity: 10 }, [
			...Array.from(
				{ length: 300 },
				(_, i): StoryFields => ({
					title: `${i} ${long}`,
					blockedReason: long,
					type: i % 10 === 9 ? 'release' : 'feature',
				}),
			),
			{ title: 'Iced', state: 'unscheduled' },
		])
		const result = await plan(projectId)
		expect(result.currentIteration.storyCount).toBe(300)
		expect(result.currentIteration.stories).toHaveLength(40)
		expect(result.futureIterations).toEqual([])
		expect(JSON.stringify(result, null, 2).length).toBeLessThan(33_000)
		expect(result.unestimated.count).toBe(270)
		expect(result.notShown).toEqual([
			expect.stringContaining('260 of 300. Read on in the same order with list_stories, offset 40,'),
			expect.stringContaining('5 of 30'),
			expect.stringMatching(/260 of 270.*leaving out state unscheduled/),
		])
		expect((await plan(projectId, { futureIterations: 4 })).currentIteration.stories).toHaveLength(100)
	}, 60_000)
})
