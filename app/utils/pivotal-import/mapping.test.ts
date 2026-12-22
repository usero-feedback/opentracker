import { describe, expect, it } from 'vitest'
import fixture from '../../../e2e/fixtures/acme_web_20250320_0915.csv?raw'
import { chunkStories, insertCount, MAX_INSERTS_PER_REQUEST } from './chunks'
import {
	blockedReason,
	buildDescription,
	buildImportPlan,
	fitPointScale,
	importEpics,
	type ImportStory,
	importProofUrl,
	isHighPriority,
	mapEstimate,
	pivotalCalendar,
	pivotalVelocity,
	projectNameFromFileName,
	IMPORT_TEXT_MAX,
	linkToImported,
	storyRefs,
} from './mapping'
import { parsePivotalCsv, type PivotalStory } from './pivotal'

const NOW = new Date('2026-12-17T00:00:00Z')

function pivotal(overrides: Partial<PivotalStory>): PivotalStory {
	return {
		row: 2,
		id: '',
		pivotalId: '',
		title: 'A story',
		labels: [],
		iteration: null,
		iterationStart: null,
		iterationEnd: null,
		type: 'feature',
		estimate: null,
		priority: '',
		state: 'unscheduled',
		createdAt: null,
		acceptedAt: null,
		deadline: null,
		requestedBy: '',
		description: '',
		url: '',
		ownedBy: [],
		blockers: [],
		comments: [],
		tasks: [],
		pullRequests: [],
		branches: [],
		...overrides,
	}
}

describe('mapEstimate', () => {
	it.each([
		[1, 1, 'none'],
		[2, 2, 'none'],
		[3, 4, 'adjusted'],
		[4, 4, 'none'],
		[5, 8, 'adjusted'],
		[8, 8, 'none'],
		[13, 8, 'adjusted'],
		[0.5, 1, 'adjusted'],
	] as const)('maps %s to %s (%s)', (estimate, points, change) => {
		expect(mapEstimate(estimate, 'feature')).toEqual({ points, change })
	})

	it('keeps zero and leaves blanks and releases unestimated', () => {
		expect(mapEstimate(0, 'feature')).toEqual({ points: 0, change: 'none' })
		expect(mapEstimate(null, 'bug')).toEqual({ points: null, change: 'none' })
		expect(mapEstimate(3, 'release')).toEqual({ points: null, change: 'none' })
	})

	it("rounds up onto the project's scale", () => {
		expect(mapEstimate(3, 'feature', 'fibonacci')).toEqual({ points: 3, change: 'none' })
		expect(mapEstimate(4, 'feature', 'fibonacci')).toEqual({ points: 5, change: 'adjusted' })
		expect(mapEstimate(13, 'feature', 'fibonacci')).toEqual({ points: 8, change: 'adjusted' })
		expect(mapEstimate(5, 'chore', 'linear')).toEqual({ points: 3, change: 'adjusted' })
	})
})

describe('fitPointScale', () => {
	it('picks the scale the estimates already use', () => {
		expect(fitPointScale([0, 1, 2, 4, 8, 8])).toBe('powers')
		expect(fitPointScale([1, 2, 3, 5, 8])).toBe('fibonacci')
		expect(fitPointScale([0, 1, 2, 3, 3])).toBe('fibonacci')
		expect(fitPointScale([])).toBe('powers')
	})

	it('picks the closest fit when none matches exactly', () => {
		expect(fitPointScale([3, 5, 13])).toBe('fibonacci')
		expect(fitPointScale([1, 2, 4, 16])).toBe('powers')
	})
})

describe('isHighPriority', () => {
	it('flags p0 and p1 only', () => {
		expect(['p0 - Critical', 'p1 - High', 'P1 - high'].map(isHighPriority)).toEqual([true, true, true])
		expect(['p2 - Medium', 'p3 - Low', 'None', '', 'p10'].map(isHighPriority)).toEqual([false, false, false, false, false])
	})
})

describe('projectNameFromFileName', () => {
	it('drops the extension and export timestamp', () => {
		expect(projectNameFromFileName('acme_web_20250320_0915.csv')).toBe('acme web')
		expect(projectNameFromFileName('Mobile App.CSV')).toBe('Mobile App')
		expect(projectNameFromFileName('backlog-20250401.csv')).toBe('backlog')
		expect(projectNameFromFileName('.csv')).toBe('Pivotal import')
	})
})

describe('buildDescription', () => {
	it('returns the body alone when there is nothing extra', () => {
		expect(buildDescription(pivotal({ description: 'Just this' }), null)).toBe('Just this')
	})

	it('appends the Pivotal link, people, tasks, blockers, PRs and branches', () => {
		const story = pivotal({
			id: '187000106',
			url: 'https://www.pivotaltracker.com/story/show/187000106',
			description: 'Body\r\ntext',
			requestedBy: 'Ana Lopez',
			ownedBy: ['Priya Nair', 'Sam Chen', 'Lee Wu'],
			tasks: [
				{ text: 'Pick a library', done: true },
				{ text: 'Template', done: false },
			],
			blockers: [
				{ text: '#187000109', resolved: false },
				{ text: 'Legal sign off', resolved: true },
			],
			pullRequests: ['https://github.com/acme/web/pull/1', 'https://github.com/acme/web/pull/2'],
			branches: ['priya/invoice-pdf'],
		})
		expect(buildDescription(story, 3)).toBe(
			[
				'Body\ntext',
				'---',
				'[Pivotal #187000106](https://www.pivotaltracker.com/story/show/187000106), requested by Ana Lopez, owned by Priya Nair, Sam Chen and Lee Wu, estimated 3 points in Pivotal.',
				'**Tasks**\n- [x] Pick a library\n- [ ] Template',
				'**Blockers**\n- Legal sign off (resolved)',
				'**Pull requests**\n- https://github.com/acme/web/pull/1',
				'**Branches**\n- `priya/invoice-pdf`',
			].join('\n\n'),
		)
	})

	it('turns open blockers into the blocked reason and keeps resolved ones out of it', () => {
		const blockers = [
			{ text: '#187000109', resolved: false },
			{ text: 'Legal sign off', resolved: true },
			{ text: 'Waiting on the bank', resolved: false },
		]
		expect(blockedReason({ blockers })).toBe('#187000109; Waiting on the bank')
		expect(blockedReason({ blockers: [{ text: 'Done', resolved: true }] })).toBeNull()
		expect(blockedReason({ blockers: [{ text: 'x'.repeat(600), resolved: false }] })?.length).toBe(500)
	})

	it('adds no Pivotal link for a file opentracker exported', () => {
		const story = pivotal({ id: '12', url: 'https://tracker.usero.io/tracker/p1?story=12', description: 'Body' })
		expect(buildDescription(story, null)).toBe('Body')
	})

	it('takes the newest http(s) pull request as the proof link and leaves it out of the description', () => {
		expect(importProofUrl({ pullRequests: [] })).toBeNull()
		expect(importProofUrl({ pullRequests: ['https://github.com/a/b/pull/1', 'not a url'] })).toBe('https://github.com/a/b/pull/1')
		const story = pivotal({ description: 'Body', pullRequests: ['https://github.com/a/b/pull/7'] })
		expect(buildDescription(story, null)).toBe('Body')
	})

	it('still writes the section when the story has no body', () => {
		expect(buildDescription(pivotal({ requestedBy: 'Ana Lopez' }), null)).toBe('---\n\nRequested by Ana Lopez.')
	})
})

describe('importEpics', () => {
	const epic = (overrides: Partial<PivotalStory>) => pivotal({ type: 'epic', ...overrides })

	it('names an epic by its label, keeping a title that differs and the comments in the description', () => {
		const comments = [{ text: 'Ship by May', author: 'Ana Lopez', date: new Date('2025-01-06T00:00:00Z') }]
		expect(
			importEpics([
				pivotal({ labels: ['ux'] }),
				epic({ title: 'Billing V2', labels: ['billing v2'], description: 'Body' }),
				epic({ title: 'Faster boards', labels: ['perf'], description: 'Body', comments }),
			]),
		).toEqual([
			{ label: 'billing v2', description: 'Body', createdAt: null },
			{
				label: 'perf',
				description: '**Faster boards**\n\nBody\n\n**Comments**\n\n**Ana Lopez**, 6 Jan 2025\n\nShip by May',
				createdAt: null,
			},
		])
	})

	it('makes a label from the title when the row has none, and one epic per label', () => {
		const epics = importEpics([epic({ title: 'Search, again' }), epic({ title: 'One', labels: ['a'] }), epic({ labels: ['a'] })])
		expect(epics.map(e => e.label)).toEqual(['Search again', 'a'])
	})
})

describe('pivotalCalendar', () => {
	it('derives a weekly calendar from the newest iteration', () => {
		const { projectStart, iterationLength } = pivotalCalendar(parsePivotalCsv(fixture), NOW)
		expect(iterationLength).toBe(7)
		expect(projectStart?.toISOString()).toBe('2024-01-01T00:00:00.000Z')
	})

	it('reads two week iterations whether the end date is inclusive or not', () => {
		const start = new Date('2025-03-03T00:00:00Z')
		for (const end of ['2025-03-16', '2025-03-17']) {
			const story = pivotal({ iteration: 2, iterationStart: start, iterationEnd: new Date(`${end}T00:00:00Z`) })
			const calendar = pivotalCalendar([story], NOW)
			expect(calendar.iterationLength).toBe(14)
			expect(calendar.projectStart?.toISOString()).toBe('2025-02-17T00:00:00.000Z')
		}
	})

	it('gives up without iteration dates', () => {
		expect(pivotalCalendar([pivotal({ iteration: 3 })], NOW)).toEqual({ projectStart: null, iterationLength: null })
	})
})

describe('pivotalVelocity', () => {
	it('averages the last three finished iterations and skips the one in progress', () => {
		const stories = [
			{ iteration: 1, state: 'accepted' as const, points: 8 },
			{ iteration: 2, state: 'accepted' as const, points: 4 },
			{ iteration: 3, state: 'accepted' as const, points: 2 },
			{ iteration: 4, state: 'accepted' as const, points: 2 },
			{ iteration: 5, state: 'accepted' as const, points: 8 },
			{ iteration: 5, state: 'started' as const, points: 4 },
		]
		expect(pivotalVelocity(stories)).toBe(Math.round((4 + 2 + 2) / 3))
	})

	it('counts empty iterations inside the window as zero', () => {
		expect(
			pivotalVelocity([
				{ iteration: 1, state: 'accepted', points: 6 },
				{ iteration: 3, state: 'accepted', points: 3 },
			]),
		).toBe(3)
	})

	it('returns null with nothing accepted', () => {
		expect(pivotalVelocity([{ iteration: 1, state: 'started', points: 2 }])).toBeNull()
	})
})

describe('buildImportPlan on a full export', () => {
	const plan = buildImportPlan(parsePivotalCsv(fixture), NOW)
	const byTitle = (title: string): ImportStory => {
		const story = plan.stories.find(s => s.title === title)
		if (!story) throw new Error(`No story "${title}"`)
		return story
	}
	const column = (filter: (s: ImportStory) => boolean) =>
		plan.stories
			.filter(filter)
			.sort((a, b) => a.position - b.position)
			.map(s => s.title)

	it('summarises what it will import', () => {
		expect(plan.summary).toEqual({
			stories: 16,
			labels: 11,
			comments: 10,
			estimatesAdjusted: 0,
			deadlinesDropped: 0,
			epics: 1,
			links: 0,
		})
		expect(plan.labels).toContain('billing v2')
		expect(plan.epics).toHaveLength(1)
		expect(plan.epics[0]).toMatchObject({ label: 'billing v2', createdAt: '2025-01-06T00:00:00.000Z' })
		expect(plan.epics[0].description).toMatch(/^Everything for the new billing\./)
	})

	it("picks the scale the export's estimates fit, and estimates bugs when the export did", () => {
		expect(plan.pointScale).toBe('fibonacci')
		expect(plan.estimateBugsAndChores).toBe(true)
	})

	it('carries over the calendar and velocity', () => {
		expect(plan.projectStart).toBe('2024-01-01T00:00:00.000Z')
		expect(plan.iterationLength).toBe(7)
		// Iterations 61 to 63: 5 + 1 + 2 points
		expect(plan.velocity).toBe(3)
	})

	it('numbers stories oldest first', () => {
		expect(plan.stories[0].title).toBe('Mobile app')
		expect(plan.stories.map(s => s.number)).toEqual(plan.stories.map((_, i) => i + 1))
		expect(plan.stories.map(s => s.createdAt)).toEqual([...plan.stories.map(s => s.createdAt)].sort())
	})

	it('keeps the icebox in export order', () => {
		expect(column(s => s.state === 'unscheduled')).toEqual([
			'Slack notifications',
			'Search is slow on big projects',
			'Mobile app',
		])
	})

	it('orders Current by Pivotal iteration, then export order', () => {
		expect(column(s => s.state !== 'unscheduled' && s.state !== 'accepted')).toEqual([
			'Invoice PDF export',
			'Invite teammates by email',
			'Dark mode for the dashboard',
			'CSV export of invoices',
			'Audit log page',
			'Usage based pricing',
			'Release 2.4',
			'Release 2.5',
		])
	})

	it('names blockers by the number their story gets, in the blocked reason and the Blockers section only', () => {
		const text = '#187000109'
		const [first, second] = buildImportPlan(
			[
				pivotal({
					id: '187000106',
					description: `See ${text}`,
					branches: [text],
					blockers: [{ text: `${text} first`, resolved: true }],
				}),
				pivotal({ id: '187000109', blockers: [{ text: 'Waiting on #187000106', resolved: false }] }),
			],
			NOW,
		).stories
		expect(first.description).toBe(
			`See ${text}\n\n---\n\nPivotal #187000106.\n\n**Blockers**\n- TR-2 first (resolved)\n\n**Branches**\n- \`${text}\``,
		)
		expect(second).toMatchObject({ number: 2, pivotalId: '187000109', blockedReason: 'Waiting on TR-1' })
	})

	it("takes an id for Pivotal's only when the file came from there", () => {
		const url = 'https://tracker.example.com/tracker/p1?story=12'
		const idOf = (row: Partial<PivotalStory>) => buildImportPlan([pivotal(row)], NOW).stories[0].pivotalId
		expect(idOf({ id: '187000109', url: 'https://www.pivotaltracker.com/story/show/187000109' })).toBe('187000109')
		expect(idOf({ id: '187000109' })).toBe('187000109')
		expect(idOf({ id: 'ABC-1' })).toBeNull()
		expect(idOf({ id: '12', url })).toBeNull()
		expect(idOf({ id: '12', url, pivotalId: '187000109' })).toBe('187000109')
		// Exported here before the column existed
		expect(idOf({ id: '12', url, description: 'Body\n\n---\n\nPivotal #187000109.' })).toBe('187000109')
	})

	it('makes a blocker that is only a story in the file a real one, and keeps every other as text', () => {
		const open = (text: string) => ({ text, resolved: false })
		const url = 'https://www.pivotaltracker.com/story/show/187000003'
		const { stories } = buildImportPlan(
			[
				pivotal({
					id: '187000001',
					blockers: [
						open('#187000002'),
						open(' #187000002 '),
						open(url),
						open('#187000001'),
						open('#187000099'),
						open('#187000002 and the bank'),
						// Cleared by hand in Pivotal while that story was still open
						{ text: '#187000004', resolved: true },
						{ text: '#187000005', resolved: true },
					],
				}),
				// Closes a loop, so it stays a note
				pivotal({ id: '187000002', blockers: [open('#187000003')] }),
				pivotal({ id: '187000003', blockers: [open('#187000001')] }),
				pivotal({ id: '187000004' }),
				pivotal({ id: '187000005', state: 'accepted' }),
			],
			NOW,
		)
		expect(stories.map(s => s.blockedBy)).toEqual([[2, 3, 5], [3], [], [], []])
		expect(stories.map(s => s.blockedReason)).toEqual(['TR-1; #187000099; TR-2 and the bank', null, 'TR-1', null, null])
		expect(stories[0].description).toContain('**Blockers**\n- TR-4 (resolved)')
		expect(stories[0].description).not.toContain('TR-5')
	})

	it('keeps the text of a blocker naming a story outside the file', () => {
		const refs = storyRefs(new Map([['187000109', 13]]))
		expect(refs('#187000109 and #999 first')).toBe('TR-13 and #999 first')
		expect(blockedReason({ blockers: [{ text: '#5012345', resolved: false }] }, refs)).toBe('#5012345')
	})

	it('keeps accept dates for Done', () => {
		expect(byTitle('Sign up with Google').acceptedAt).toBe('2025-02-27T00:00:00.000Z')
		expect(byTitle('Invoice PDF export').acceptedAt).toBeNull()
	})

	it('marks stories with an open blocker as blocked', () => {
		expect(byTitle('Invoice PDF export')).toMatchObject({
			blockedReason: null,
			blockedBy: [byTitle('CSV export of invoices').number],
		})
		expect(byTitle('Sign up with Google')).toMatchObject({ blockedReason: null, blockedBy: [] })
	})

	it('maps fields', () => {
		expect(byTitle('Sign up with Google')).toMatchObject({
			type: 'feature',
			points: 5,
			priority: false,
			labels: ['auth', 'onboarding'],
		})
		expect(byTitle('Password reset email lands in spam')).toMatchObject({ type: 'bug', points: 1, priority: true })
		expect(byTitle('Upgrade Postgres to 16')).toMatchObject({ type: 'chore', points: null })
		// Pivotal's 0 is a real estimate on every scale
		expect(byTitle('Usage based pricing').points).toBe(0)
		expect(byTitle('Release 2.4')).toMatchObject({ type: 'release', deadline: '2025-03-28', points: null })
		expect(byTitle('Sign up with Google').createdAt).toBe('2025-02-10T00:00:00.000Z')
	})

	it('keeps the original author and date in comments, in order', () => {
		const comments = byTitle('Slack notifications').comments
		expect(comments.map(c => c.content)).toEqual([
			'**Sam Chen**, 14 Jan 2025\n\nLots of asks for this.',
			'**Ana Lopez**, 2 Feb 2025\n\nAlso Teams?',
			'**Sam Chen**, 3 Feb 2025\n\nLater.',
		])
		expect(comments.map(c => c.createdAt)).toEqual([
			'2025-01-14T00:00:00.000Z',
			'2025-02-02T00:00:01.000Z',
			'2025-02-03T00:00:02.000Z',
		])
	})

	it('keeps Pivotal estimates that fit the scale as they are', () => {
		expect(byTitle('Invoice PDF export').points).toBe(3)
		expect(byTitle('Invoice PDF export').description).not.toContain('estimated')
	})

	it('notes the Pivotal estimate when it changed', () => {
		const powers = buildImportPlan(parsePivotalCsv(fixture.replace(/,feature,5,/g, ',feature,13,')), NOW)
		const google = powers.stories.find(s => s.title === 'Sign up with Google')
		expect(google?.points).toBe(8)
		expect(google?.description).toContain('estimated 13 points in Pivotal')
	})
})

describe('owners and requesters from Pivotal names', () => {
	const story = pivotal({ requestedBy: 'Ana Lopez', ownedBy: ['Priya Nair', 'Sam Chen'], createdAt: NOW })

	it('maps names that match a member and keeps the rest as the description note', () => {
		const [mapped] = buildImportPlan([story], NOW, ['priya.nair@acme.test']).stories
		expect(mapped.ownedBy).toEqual(['Priya Nair'])
		expect(mapped.requestedBy).toBeNull()
		expect(mapped.description).toContain('Requested by Ana Lopez, owned by Sam Chen.')
		expect(mapped.description).not.toContain('Priya')
	})

	it('drops the note when everyone matches, by email as well as by name', () => {
		const [mapped] = buildImportPlan([pivotal({ requestedBy: 'ana@acme.test', ownedBy: ['Priya Nair'], createdAt: NOW })], NOW, [
			'ana@acme.test',
			'priya_nair@acme.test',
		]).stories
		expect(mapped).toMatchObject({ requestedBy: 'ana@acme.test', ownedBy: ['Priya Nair'], description: '' })
	})

	it('maps nobody without members, as before', () => {
		const [mapped] = buildImportPlan([story], NOW).stories
		expect(mapped).toMatchObject({ requestedBy: null, ownedBy: [] })
		expect(mapped.description).toContain('Requested by Ana Lopez, owned by Priya Nair and Sam Chen.')
	})
})

describe('linkToImported', () => {
	const link = (id: number) => `https://www.pivotaltracker.com/story/show/${id}`
	const plan = buildImportPlan(
		[
			pivotal({
				id: '187000101',
				url: link(187000101),
				description: `After ${link(187000102)}, not ${link(999)}`,
				comments: [{ text: `Same as ${link(187000102)}`, author: 'Ana Lopez', date: NOW }],
				tasks: [{ text: `Check ${link(187000102)}`, done: false }],
			}),
			pivotal({ id: '187000102', url: link(187000102) }),
			pivotal({ type: 'epic', title: 'Billing', description: `Starts with ${link(187000101)}` }),
		],
		NOW,
	)

	it('points links in descriptions, comments and epics at the stories in the file, and counts them', () => {
		const { stories, epics, links } = linkToImported(plan, number => `/s/${number}`)
		expect(stories[0].description).toBe(
			`After /s/2, not ${link(999)}\n\n---\n\n[Pivotal #187000101](${link(187000101)}).\n\n**Tasks**\n- [ ] Check /s/2`,
		)
		expect(stories[0].comments[0].content).toBe('**Ana Lopez**, 17 Dec 2026\n\nSame as /s/2')
		// The note of where a story came from still names Pivotal
		expect(stories[1].description).toBe(plan.stories[1].description)
		expect(epics[0].description).toBe('Starts with /s/1')
		expect(links).toBe(4)
		expect(plan.summary.links).toBe(4)
	})

	it('leaves a text whole when new links would push it past what an import takes', () => {
		const old = link(187000102)
		const text = (length: number) => `${old} ${'x'.repeat(length - old.length - 1)}`
		const longer = `${old}/much/longer`
		const room = longer.length - old.length
		const described = (length: number) => ({ ...plan.stories[0], description: text(length), comments: [] })
		const rewrite = (length: number) =>
			linkToImported({ stories: [described(length), plan.stories[1]], epics: [] }, () => longer).stories[0].description
		expect(rewrite(IMPORT_TEXT_MAX - room)).toHaveLength(IMPORT_TEXT_MAX)
		expect(rewrite(IMPORT_TEXT_MAX - room + 1)).toBe(text(IMPORT_TEXT_MAX - room + 1))
	})

	it('leaves the plan itself as the file had it', () => {
		linkToImported(plan, () => 'x')
		expect(plan.stories[0].description).toContain(`After ${link(187000102)}`)
	})
})

describe('chunkStories', () => {
	const story = (comments: number, labels: number, owners = 0): ImportStory => ({
		number: 1,
		requestedBy: null,
		ownedBy: Array.from({ length: owners }, (_, i) => `o${i}@example.com`),
		pivotalId: null,
		title: 'x',
		description: '',
		type: 'feature',
		state: 'unstarted',
		points: null,
		priority: false,
		position: 0,
		deadline: null,
		createdAt: null,
		acceptedAt: null,
		blockedReason: null,
		blockedBy: [],
		proofUrl: null,
		labels: Array.from({ length: labels }, (_, i) => `l${i}`),
		comments: Array.from({ length: comments }, () => ({ content: 'c', createdAt: null })),
	})

	it('keeps a small project in one request', () => {
		expect(chunkStories(Array.from({ length: 20 }, () => story(2, 1)))).toHaveLength(1)
	})

	it('splits thousands of stories into requests inside the insert budget, in order', () => {
		const stories = Array.from({ length: 4000 }, (_, i) => ({ ...story(i % 7, i % 3, i % 3), title: `s${i}` }))
		const chunks = chunkStories(stories)
		expect(chunks.length).toBeGreaterThan(1)
		for (const chunk of chunks) expect(insertCount(chunk)).toBeLessThanOrEqual(MAX_INSERTS_PER_REQUEST)
		expect(chunks.flat().map(s => s.title)).toEqual(stories.map(s => s.title))
	})

	it('splits on payload size too', () => {
		const big = { ...story(0, 0), description: 'x'.repeat(600_000) }
		expect(chunkStories([big, big, big])).toHaveLength(2)
	})
})
