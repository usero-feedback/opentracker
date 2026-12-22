import type { PrismaClient } from '@prisma/client'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createTestDb } from '~/test/d1'
import { fixedCalendar } from '../iterations'
import { createTrackerDb, type Story } from '../tracker-db.server'
import { chunkStories } from './chunks'
import { parseCsv, unescapeFormula } from './csv'
import { exportFileName, exportPivotalCsv, loadExportStories, toCsv } from './export.server'
import { importBlockers, importStories, startImport } from './import.server'
import { buildImportPlan, projectNameFromFileName } from './mapping'
import { parsePivotalCsv } from './pivotal'

let prisma: PrismaClient
let dispose: () => Promise<void>
let userId: string

const DAY = 24 * 60 * 60 * 1000
const now = new Date()
const daysAgo = (days: number, minutes = 0) => new Date(now.getTime() - days * DAY + minutes * 60 * 1000)

beforeAll(async () => {
	const db = await createTestDb()
	prisma = db.prisma
	dispose = db.dispose
	userId = (await prisma.user.create({ data: { email: 'me@example.com', password: 'x' } })).id
})

afterAll(async () => {
	await prisma.$disconnect()
	await dispose()
})

interface Seed {
	title: string
	pivotalId?: string
	state: string
	position: number
	type?: string
	description?: string
	points?: number | null
	priority?: boolean
	deadline?: string | null
	acceptedAt?: Date | null
	blockedReason?: string | null
	proofUrl?: string | null
	labels?: string[]
	comments?: string[]
}

async function seedProject(name: string, seeds: Seed[]): Promise<string> {
	const project = await prisma.project.create({ data: { name, userId, createdAt: daysAgo(60), iterationLength: 7 } })
	const db = createTrackerDb(prisma, project.id)
	for (const [i, seed] of seeds.entries()) {
		const labels = await Promise.all((seed.labels ?? []).map(l => db.findOrCreateLabel(l)))
		const acceptedAt = seed.acceptedAt ?? null
		const story = await prisma.story.create({
			data: {
				projectId: project.id,
				number: i + 1,
				pivotalId: seed.pivotalId,
				title: seed.title,
				description: seed.description ?? '',
				type: seed.type ?? 'feature',
				state: seed.state,
				points: seed.points ?? null,
				priority: seed.priority ?? false,
				position: seed.position,
				deadline: seed.deadline ?? null,
				acceptedAt,
				iteration: acceptedAt ? Math.floor((acceptedAt.getTime() - daysAgo(60).getTime()) / (7 * DAY)) + 1 : null,
				blockedReason: seed.blockedReason ?? null,
				proofUrl: seed.proofUrl ?? null,
				createdAt: daysAgo(50 - i, i),
				labels: { create: labels.map(l => ({ label: { connect: { id: l.id } } })) },
			},
		})
		for (const [j, content] of (seed.comments ?? []).entries()) {
			await prisma.comment.create({ data: { storyId: story.id, content, createdAt: daysAgo(10 - i, j) } })
		}
	}
	return project.id
}

/** Everything a person sees on the board, in board order. */
async function board(projectId: string) {
	const db = createTrackerDb(prisma, projectId)
	const shape = async (s: Story) => ({
		number: s.number,
		pivotalId: s.pivotalId,
		title: s.title,
		description: s.description,
		type: s.type,
		state: s.state,
		points: s.points,
		priority: s.priority,
		deadline: s.deadline,
		blockedReason: s.blockedReason,
		blockedBy: await prisma.storyBlocker.findMany({
			where: { storyId: s.id },
			orderBy: { blocker: { number: 'asc' } },
			select: { blocker: { select: { title: true } } },
		}),
		proofUrl: s.proofUrl,
		createdAt: s.createdAt.toISOString(),
		acceptedAt: s.acceptedAt?.toISOString() ?? null,
		labels: s.labels.map(l => l.name).sort(),
		comments: (await db.getStoryComments(s.id)).map(c => c.content),
	})
	const [current, icebox, done] = await Promise.all([db.getCurrentStories(), db.getIceboxStories(), db.getDoneStories()])
	return {
		current: await Promise.all(current.map(shape)),
		icebox: await Promise.all(icebox.map(shape)),
		done: await Promise.all(done.map(shape)),
	}
}

describe('CSV export', () => {
	it('round-trips through the Pivotal importer into an identical board', async () => {
		const name = 'Round trip'
		const original = await seedProject(name, [
			{
				title: 'Checkout, with "quotes"',
				state: 'started',
				position: 2,
				points: 2,
				priority: true,
				labels: ['api', 'ui'],
				description: 'Line one, with a comma\n\n- [x] Parse it\n- [ ] Ship it\n\n"Quoted" end',
				comments: ['First pass done', 'Looks off on Safari (Bob - Oct 1, 2024)'],
			},
			{
				title: 'Payouts',
				pivotalId: '187000109',
				state: 'unstarted',
				position: 3,
				points: 4,
				blockedReason: 'Waiting on "bank", keys',
			},
			{
				title: 'Crash on save',
				state: 'rejected',
				type: 'bug',
				position: 1,
				proofUrl: 'https://github.com/acme/web/pull/42?tab=files,diff',
			},
			{ title: 'Release 1.0', state: 'unstarted', type: 'release', position: 4, deadline: '2027-01-15' },
			{ title: 'Dark mode', state: 'unscheduled', type: 'chore', position: 1, labels: ['ui'] },
			{ title: 'Someday', state: 'unscheduled', position: 0, description: 'Multi\nline' },
			{
				title: '=HYPERLINK("http://evil.example")',
				state: 'unscheduled',
				position: 2,
				description: '- [ ] First task\n- [x] Second task',
				labels: ['@team'],
				comments: ['+1 from me', '-1, not yet'],
			},
			{ title: 'Sign up', state: 'accepted', position: 0, points: 4, acceptedAt: daysAgo(10), comments: ['Shipped'] },
			{ title: 'Log in', state: 'accepted', position: 9, points: 1, acceptedAt: daysAgo(3) },
		])

		// Payouts waits for a story below it and one already accepted, next to its note; Dark mode for one and has no note
		const ids = new Map((await prisma.story.findMany({ where: { projectId: original } })).map(s => [s.title, s.id]))
		await prisma.storyBlocker.createMany({
			data: [
				['Payouts', 'Dark mode'],
				['Payouts', 'Sign up'],
				['Dark mode', 'Crash on save'],
			].map(([waiting, blocker]) => ({
				storyId: ids.get(waiting) ?? '',
				blockerId: ids.get(blocker) ?? '',
				projectId: original,
			})),
		})
		const csv = exportPivotalCsv(
			{ name, url: `http://localhost/tracker/${original}`, calendar: fixedCalendar(daysAgo(60), 7) },
			await loadExportStories(prisma, original),
		)
		const fileName = exportFileName(name, now)
		const plan = buildImportPlan(parsePivotalCsv(csv), now)
		expect(plan.summary).toMatchObject({ stories: 9, estimatesAdjusted: 0 })
		expect(plan.pointScale).toBe('powers')
		expect(csv).toContain(`"'=HYPERLINK(""http://evil.example"")"`)
		expect(csv.split('\r\n')[0]).toContain(
			'Owned By,Blocker,Blocker Status,Blocker,Blocker Status,Blocker,Blocker Status,Pull Request',
		)
		expect(csv).toContain('"Waiting on ""bank"", keys",unresolved,#5,unresolved,#8,resolved,')
		expect(csv).toContain(`"'- [ ] First task\n- [x] Second task"`)

		const secret = 'export-test-secret'
		const { projectId: copy, importToken } = await startImport(
			prisma,
			userId,
			{
				type: 'start',
				name: projectNameFromFileName(fileName),
				projectStart: plan.projectStart,
				iterationLength: plan.iterationLength,
				velocity: plan.velocity,
				pointScale: plan.pointScale,
				estimateBugsAndChores: plan.estimateBugsAndChores,
				labels: plan.labels,
				nextStoryNumber: plan.stories.length + 1,
			},
			secret,
			now,
		)
		for (const chunk of chunkStories(plan.stories))
			await importStories(prisma, userId, copy, chunk, { secret, token: importToken }, now)
		const blockers = plan.stories.flatMap(s => s.blockedBy.map(blockedBy => ({ story: s.number, blockedBy })))
		await importBlockers(prisma, userId, copy, blockers, { secret, token: importToken }, now)

		const [before, after, imported] = await Promise.all([
			board(original),
			board(copy),
			prisma.project.findUniqueOrThrow({ where: { id: copy }, select: { name: true, iterationLength: true } }),
		])
		expect(after).toEqual(before)
		expect(before.current.find(s => s.title === 'Crash on save')?.proofUrl).toBe(
			'https://github.com/acme/web/pull/42?tab=files,diff',
		)
		expect(before.current.map(s => s.title)).toEqual(['Crash on save', 'Checkout, with "quotes"', 'Payouts', 'Release 1.0'])
		expect(imported).toEqual({ name, iterationLength: 7 })
	})

	it('exports owners and the requester by email, and an import back gives them to the members it can match', async () => {
		const teammate = await prisma.user.create({ data: { email: 'sam.chen@example.com', password: 'x' } })
		const original = await seedProject('People', [{ title: 'Paired', state: 'started', position: 0 }])
		const story = await prisma.story.findFirstOrThrow({ where: { projectId: original } })
		await prisma.story.update({ where: { id: story.id }, data: { requestedById: teammate.id } })
		const gone = await prisma.user.create({ data: { email: 'gone@example.com', password: 'x' } })
		await prisma.projectMember.createMany({
			data: [
				{ projectId: original, userId, role: 'owner' },
				{ projectId: original, userId: teammate.id, role: 'member' },
			],
		})
		await prisma.storyOwner.createMany({
			data: [
				{ storyId: story.id, userId },
				{ storyId: story.id, userId: teammate.id },
				{ storyId: story.id, userId: gone.id },
			],
		})

		const csv = exportPivotalCsv(
			{ name: 'People', url: `http://localhost/tracker/${original}`, calendar: fixedCalendar(daysAgo(60), 7) },
			await loadExportStories(prisma, original),
		)
		expect(csv).not.toContain('gone@example.com')
		const [header, row] = parseCsv(csv)
		expect(header.filter(h => h === 'Owned By')).toHaveLength(2)
		expect(row[header.indexOf('Requested By')]).toBe('sam.chen@example.com')

		// The importer is the new project's only member
		const [planned] = buildImportPlan(parsePivotalCsv(csv), now, ['me@example.com']).stories
		expect(planned.ownedBy).toEqual(['me@example.com'])
		expect(planned.description).toContain('Requested by sam.chen@example.com, owned by sam.chen@example.com.')

		const secret = 'export-test-secret'
		const { projectId: copy, importToken } = await startImport(
			prisma,
			userId,
			{
				type: 'start',
				name: 'People copy',
				projectStart: null,
				iterationLength: null,
				velocity: null,
				labels: [],
				nextStoryNumber: 2,
			},
			secret,
			now,
		)
		await importStories(prisma, userId, copy, [planned], { secret, token: importToken }, now)
		const imported = await prisma.story.findFirstOrThrow({
			where: { projectId: copy },
			select: { requestedById: true, owners: { select: { userId: true } } },
		})
		expect(imported).toEqual({ requestedById: userId, owners: [{ userId }] })
	})

	it("adds a Pivotal Id column only for a project that has some, so Id is never taken for Pivotal's", async () => {
		const url = 'http://localhost/tracker/p1'
		const project = { name: 'Plain', url, calendar: fixedCalendar(daysAgo(60), 7) }
		const plain = await loadExportStories(prisma, await seedProject('Plain', [{ title: 'Here', state: 'started', position: 0 }]))
		const csv = exportPivotalCsv(project, plain)
		expect(csv).not.toContain('Pivotal Id')
		expect(buildImportPlan(parsePivotalCsv(csv), now).stories[0].pivotalId).toBeNull()

		const mixed = exportPivotalCsv(project, [...plain, { ...plain[0], number: 2, pivotalId: '187000109' }])
		expect(buildImportPlan(parsePivotalCsv(mixed), now).stories.map(s => s.pivotalId)).toEqual([null, '187000109'])
	})

	it('names the file the way the importer reads a project name back', () => {
		expect(exportFileName('Acme web', new Date('2026-12-17T09:05:00Z'))).toBe('Acme_web_20261217_0905.csv')
		expect(projectNameFromFileName('Acme_web_20261217_0905.csv')).toBe('Acme web')
		expect(exportFileName('!!!', new Date('2026-12-17T09:05:00Z'))).toBe('project_20261217_0905.csv')
	})

	it('quotes cells with commas, quotes and line breaks', () => {
		expect(toCsv([['a', 'b,c', 'say "hi"', 'two\nlines']])).toBe('a,"b,c","say ""hi""","two\nlines"\r\n')
	})

	it("prefixes cells that would run as a formula with '", () => {
		const cells = ['=1+1', '+1', '-x', '@me', '\tx', 'a=b', "'=quoted", "'plain"]
		expect(toCsv([cells])).toBe(`'=1+1,'+1,'-x,'@me,'\tx,a=b,''=quoted,'plain\r\n`)
		expect(parseCsv(toCsv([cells]))[0].map(unescapeFormula)).toEqual(cells)
	})
})
