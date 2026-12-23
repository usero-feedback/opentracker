import type { PrismaClient } from '@prisma/client'
import type { AppLoadContext } from 'react-router'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { z } from 'zod'
import { myWork as myWorkTool } from '~/mcp/tools/myWork'
import { loader as boardLoader } from '~/routes/tracker.$projectId'
import { loader as projectsLoader } from '~/routes/tracker._index'
import { groupStoriesIntoIterations } from '~/utils/iteration-planning'
import { WORK_PER_PROJECT } from '~/utils/overview.server'
import { createTestDb } from './d1'
import { sessionCookie, testContext } from './context'
import { mcpContext, okOf, runTool } from './mcp'

const DAY = 24 * 60 * 60 * 1000
const daysAgo = (days: number) => new Date(Date.now() - days * DAY)

type User = { id: string; email: string }
interface Seed {
	title: string
	state: string
	type?: string
	points?: number | null
	acceptedAt?: Date | null
	updatedAt?: Date
	blockedReason?: string
	owners?: User[]
}

let prisma: PrismaClient
let db: Awaited<ReturnType<typeof createTestDb>>['db']
let dispose: () => Promise<void>
let context: AppLoadContext
let teammate: User

beforeAll(async () => {
	const testDb = await createTestDb()
	prisma = testDb.prisma
	db = testDb.db
	dispose = testDb.dispose
	context = testContext(db)
	teammate = await newUser('teammate')
})

afterAll(async () => {
	await prisma.$disconnect()
	await dispose()
})

function newUser(name: string): Promise<User> {
	return prisma.user.create({
		data: { email: `${name}-${crypto.randomUUID()}@example.com`, password: 'x' },
		select: { id: true, email: true },
	})
}

interface ProjectSeed {
	name: string
	members: Array<[User, string]>
	stories: Seed[]
	age?: number
	velocityOverride?: number
	estimateBugsAndChores?: boolean
}

async function seedProject({ name, members, stories, age = 45, velocityOverride, estimateBugsAndChores }: ProjectSeed) {
	const project = await prisma.project.create({
		data: {
			name,
			userId: members[0][0].id,
			createdAt: daysAgo(age),
			velocity: 10,
			velocityOverride,
			estimateBugsAndChores,
			members: { create: members.map(([user, role]) => ({ userId: user.id, role })) },
		},
	})
	for (const [i, seed] of stories.entries()) {
		await prisma.story.create({
			data: {
				projectId: project.id,
				number: i + 1,
				title: seed.title,
				type: seed.type ?? 'feature',
				state: seed.state,
				points: seed.points,
				position: i,
				acceptedAt: seed.acceptedAt,
				updatedAt: seed.updatedAt,
				blockedReason: seed.blockedReason,
				owners: { create: (seed.owners ?? []).map(user => ({ userId: user.id })) },
			},
		})
	}
	return project.id
}

async function projectsPage(user: User, loadContext = context) {
	const request = new Request('http://localhost/tracker?list', { headers: { Cookie: await sessionCookie(context, user) } })
	const result = await projectsLoader({ request, params: {}, context: loadContext })
	if (result instanceof Response) throw new Error(`expected the list, got ${result.status}`)
	return result.data
}

/** The current iteration's points as the board's own header works them out. */
async function boardHeader(projectId: string, user: User) {
	const request = new Request(`http://localhost/tracker/${projectId}`, {
		headers: { Cookie: await sessionCookie(context, user) },
	})
	const { data } = await boardLoader({ request, params: { projectId }, context })
	const [current] = groupStoriesIntoIterations(data.currentStories, {
		velocity: data.project.velocity,
		calendar: data.project.calendar,
		acceptedPoints: data.acceptedStories.reduce((sum, s) => sum + (s.points ?? 0), 0),
	})
	return {
		velocity: data.project.velocity,
		acceptedPoints: current?.acceptedPoints ?? 0,
		plannedPoints: current?.totalPoints ?? 0,
	}
}

describe('project stats', () => {
	it('say what each board says', async () => {
		const user = await newUser('stats')
		const mine: Array<[User, string]> = [[user, 'owner']]
		const open: Seed[] = [
			{ title: 'Delivered', state: 'delivered', points: 2 },
			{ title: 'Started bug', state: 'started', type: 'bug', points: 1 },
			{ title: 'Blocked', state: 'started', points: 1, blockedReason: 'Waiting on keys' },
			{ title: 'Next', state: 'unstarted', points: 2 },
			{ title: 'Unestimated', state: 'unstarted', points: null, blockedReason: 'Needs a design' },
			{ title: 'Later', state: 'unstarted', points: 8 },
			{ title: 'Iced and blocked', state: 'unscheduled', points: 8, blockedReason: 'Someday' },
		]
		const accepted = (days: number, points: number): Seed => ({
			title: `Accepted ${days} days ago`,
			state: 'accepted',
			points,
			acceptedAt: daysAgo(days),
		})
		const ids = await Promise.all([
			// Velocity from the last three iterations
			seedProject({ name: 'Steady', members: mine, stories: [...open, accepted(0, 4), accepted(8, 4), accepted(16, 8)] }),
			// Accepts before the window: its quiet iterations count as zeros
			seedProject({ name: 'Slowed down', members: mine, stories: [...open, accepted(8, 8), accepted(40, 2)] }),
			// No accepts before the window: velocity averages only since the first one
			seedProject({ name: 'Late start', members: mine, stories: [...open, accepted(8, 8)] }),
			seedProject({ name: 'New', members: mine, stories: open, age: 0 }),
			seedProject({ name: 'By hand', members: mine, stories: [...open, accepted(8, 8)], velocityOverride: 5 }),
			seedProject({ name: 'Estimates bugs', members: mine, stories: open, estimateBugsAndChores: true }),
			seedProject({
				name: 'Undated',
				members: mine,
				stories: [...open, { title: 'No date', state: 'accepted', points: 2, updatedAt: new Date() }],
			}),
			seedProject({ name: 'Empty', members: mine, stories: [] }),
		])
		const { projects } = await projectsPage(user)
		expect(projects).toHaveLength(ids.length)
		for (const project of projects) {
			const { velocity, acceptedPoints, plannedPoints } = project.stats
			expect({ name: project.name, velocity, acceptedPoints, plannedPoints }).toEqual({
				name: project.name,
				...(await boardHeader(project.id, user)),
			})
		}
		const stats = new Map(projects.map(p => [p.name, p.stats]))
		expect(stats.get('Slowed down')?.velocity).toBe(3)
		expect(stats.get('Late start')?.velocity).toBe(8)
		// The icebox's blocked story isn't holding anyone up
		expect(stats.get('New')).toMatchObject({ stories: 7, acceptedPoints: 0, plannedPoints: 5, delivered: 1, blocked: 2 })
		expect(stats.get('Empty')).toEqual({
			stories: 0,
			velocity: 10,
			acceptedPoints: 0,
			plannedPoints: 0,
			delivered: 0,
			blocked: 0,
		})
	})

	it('take the same handful of queries for 2 projects and for 20', async () => {
		const count = async (projects: number) => {
			const user = await newUser(`scale-${projects}`)
			for (let i = 0; i < projects; i++) {
				await seedProject({
					name: `Scale ${i}`,
					members: [[user, 'owner']],
					stories: [
						{ title: 'Mine', state: 'started', points: 2, owners: [user] },
						{ title: 'Accepted', state: 'accepted', points: 2, acceptedAt: daysAgo(8) },
					],
				})
			}
			const queries: string[] = []
			const counted = new Proxy(db, {
				get(target, key) {
					if (key === 'prepare') {
						return (sql: string) => {
							queries.push(sql)
							return target.prepare(sql)
						}
					}
					const value: unknown = Reflect.get(target, key)
					return typeof value === 'function' ? value.bind(target) : value
				},
			})
			const page = await projectsPage(user, testContext(counted))
			expect(page.projects).toHaveLength(projects)
			expect(page.myWork).toHaveLength(projects)
			return queries
		}
		const [few, many] = [await count(2), await count(20)]
		expect(many.length).toBe(few.length)
		// Two of them for what each team calls the people on the cards, and one for labels, read before knowing whether any card has one
		expect(many.length).toBeLessThanOrEqual(19)
	}, 60_000)
})

describe('My work across projects', () => {
	it('lists what I own by project, and only in projects I can work in', async () => {
		const user = await newUser('worker')
		const own = (title: string, state: string): Seed => ({ title, state, points: 1, owners: [user] })
		const [shop, , , hidden] = await Promise.all([
			seedProject({
				name: 'Shop',
				members: [[user, 'owner']],
				stories: [
					own('Planned', 'unstarted'),
					own('Review', 'delivered'),
					own('Doing', 'started'),
					own('Rework', 'rejected'),
					own('Done', 'accepted'),
					own('Iced', 'unscheduled'),
					{ title: 'Theirs', state: 'started', points: 1, owners: [teammate] },
				],
			}),
			// A viewer reads the board; what they owned before isn't theirs to do
			seedProject({
				name: 'Watching',
				members: [
					[teammate, 'owner'],
					[user, 'viewer'],
				],
				stories: [own('Viewer story', 'started')],
			}),
			seedProject({ name: 'Nothing of mine', members: [[user, 'member']], stories: [] }),
			// Left the team but still named on the story
			seedProject({ name: 'Not mine', members: [[teammate, 'owner']], stories: [own('Left behind', 'started')] }),
		])

		const page = await projectsPage(user)
		expect(page.projects.map(p => p.name).sort()).toEqual(['Nothing of mine', 'Shop', 'Watching'])
		expect(page.projects.find(p => p.name === 'Watching')?.stats.plannedPoints).toBe(1)
		expect(JSON.stringify(page)).not.toContain(hidden)
		expect(page.myWork.map(w => [w.project.name, w.groups.map(g => [g.state, g.shown.map(s => s.title)])])).toEqual([
			[
				'Shop',
				[
					['rejected', ['Rework']],
					['started', ['Doing']],
					['delivered', ['Review']],
					['unstarted', ['Planned']],
				],
			],
		])

		const ctx = await mcpContext(prisma, user)
		const Listed = z.object({
			stories: z.array(z.object({ title: z.string(), project: z.object({ id: z.string(), name: z.string() }) })),
			totalCount: z.number(),
			nextOffset: z.number().nullable(),
		})
		const first = Listed.parse(okOf(await runTool(myWorkTool, { limit: 3 }, ctx)))
		expect(first.stories.map(s => s.title)).toEqual(['Rework', 'Doing', 'Review'])
		expect(first.stories[0].project).toEqual({ id: shop, name: 'Shop' })
		expect(first).toMatchObject({ totalCount: 4, nextOffset: 3 })
		const rest = Listed.parse(okOf(await runTool(myWorkTool, { limit: 3, offset: 3 }, ctx)))
		expect(rest.stories.map(s => s.title)).toEqual(['Planned'])
		expect(rest.nextOffset).toBeNull()
	})

	it('sends the first few cards of a long list, with task and comment counts in place of the text', async () => {
		const user = await newUser('busy')
		const projectId = await seedProject({
			name: 'Busy',
			members: [[user, 'owner']],
			stories: Array.from({ length: 30 }, (_, i) => ({
				title: `Story ${i + 1}`,
				state: i < 5 ? 'started' : 'unstarted',
				points: 2,
				owners: [user],
			})),
		})
		const first = { projectId_number: { projectId, number: 1 } }
		await prisma.story.update({ where: first, data: { description: 'Secret plan\n- [x] one\n- [ ] two' } })
		await prisma.story.update({ where: first, data: { comments: { create: [{ content: 'a' }, { content: 'b' }] } } })

		const page = await projectsPage(user)
		const [work] = page.myWork
		expect(work).toMatchObject({ count: 30, hidden: 30 - WORK_PER_PROJECT })
		expect(work.groups.map(g => [g.state, g.count, g.points, g.shown.length])).toEqual([
			['started', 5, 10, 5],
			['unstarted', 25, 50, WORK_PER_PROJECT - 5],
		])
		expect(work.groups[0].shown[0]).toMatchObject({ title: 'Story 1', tasks: { done: 1, total: 2 }, commentCount: 2 })
		expect(work.groups[0].shown[1]).toMatchObject({ tasks: null, commentCount: 0 })
		expect(JSON.stringify(page)).not.toContain('Secret plan')
	})
})
