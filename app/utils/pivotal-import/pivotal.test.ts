import { describe, expect, it } from 'vitest'
import fixture from '../../../e2e/fixtures/acme_web_20250320_0915.csv?raw'
import { parseCsv } from './csv'
import { parsePivotalComment, parsePivotalCsv, parsePivotalDate, PivotalImportError } from './pivotal'

const HEADER = 'Id,Title,Labels,Type,Estimate,Current State,Comment,Comment,Task,Task Status,Task,Task Status'

describe('parsePivotalDate', () => {
	it('reads the export format as a UTC day', () => {
		expect(parsePivotalDate('Oct 15, 2014')?.toISOString()).toBe('2014-10-15T00:00:00.000Z')
		expect(parsePivotalDate('Mar 3, 2025')?.toISOString()).toBe('2025-03-03T00:00:00.000Z')
	})

	it('ignores a time after the date and accepts ISO dates', () => {
		expect(parsePivotalDate('Oct 15, 2014 4:05 pm')?.toISOString()).toBe('2014-10-15T00:00:00.000Z')
		expect(parsePivotalDate('2024-02-29')?.toISOString()).toBe('2024-02-29T00:00:00.000Z')
		expect(parsePivotalDate('2024-02-29 10:00')?.toISOString()).toBe('2024-02-29T00:00:00.000Z')
	})

	it('keeps the time of a full ISO timestamp, which our own export writes', () => {
		expect(parsePivotalDate('2024-02-29T10:00:00Z')?.toISOString()).toBe('2024-02-29T10:00:00.000Z')
		expect(parsePivotalDate('2024-02-29T10:00:00.123+02:00')?.toISOString()).toBe('2024-02-29T08:00:00.123Z')
	})

	it('returns null for blanks and nonsense', () => {
		expect(parsePivotalDate('')).toBeNull()
		expect(parsePivotalDate('soon')).toBeNull()
		expect(parsePivotalDate('Foo 3, 2025')).toBeNull()
	})
})

describe('parsePivotalComment', () => {
	it('reads the authorless timestamp our export appends, and leaves other trailing brackets alone', () => {
		const ours = parsePivotalComment('Fixed (see PR) (2026-12-17T09:05:00.000Z)')
		expect(ours).toEqual({ text: 'Fixed (see PR)', author: null, date: new Date('2026-12-17T09:05:00.000Z') })
		expect(parsePivotalComment('Fixed (see PR)')).toEqual({ text: 'Fixed (see PR)', author: null, date: null })
	})

	it('splits off the author and date Pivotal appends', () => {
		const comment = parsePivotalComment('Looks good (on staging). (Ana Lopez - Feb 26, 2025)')
		expect(comment.text).toBe('Looks good (on staging).')
		expect(comment.author).toBe('Ana Lopez')
		expect(comment.date?.toISOString()).toBe('2025-02-26T00:00:00.000Z')
	})

	it('keeps hyphenated names', () => {
		expect(parsePivotalComment('ok (Mary-Jane O-Neil - Jan 2, 2025)').author).toBe('Mary-Jane O-Neil')
	})

	it('leaves a comment without a signature alone', () => {
		expect(parsePivotalComment('Just text (with a note)')).toEqual({ text: 'Just text (with a note)', author: null, date: null })
	})
})

describe('parsePivotalCsv on a full export', () => {
	const stories = parsePivotalCsv(fixture)

	it('has a cell for every column on every row', () => {
		const rows = parseCsv(fixture)
		for (const row of rows) expect(row).toHaveLength(rows[0].length)
	})

	it('reads every row, epics included', () => {
		expect(stories).toHaveLength(17)
		expect(stories.filter(s => s.type === 'epic')).toHaveLength(1)
	})

	it('reads the scalar columns', () => {
		const story = stories[0]
		expect(story).toMatchObject({
			row: 2,
			id: '187000101',
			title: 'Sign up with Google',
			labels: ['auth', 'onboarding'],
			iteration: 61,
			type: 'feature',
			estimate: 5,
			priority: 'p2 - Medium',
			state: 'accepted',
			requestedBy: 'Ana Lopez',
			url: 'https://www.pivotaltracker.com/story/show/187000101',
		})
		expect(story.acceptedAt?.toISOString()).toBe('2025-02-27T00:00:00.000Z')
		expect(story.iterationStart?.toISOString()).toBe('2025-02-24T00:00:00.000Z')
		expect(story.description).toBe(
			'Most people who bounce at sign up say they don\'t want another password.\n\nAdd a "Continue with Google" button above the email form.',
		)
	})

	it('collects repeated columns and drops the empty ones', () => {
		const story = stories[0]
		expect(story.ownedBy).toEqual(['Sam Chen', 'Priya Nair'])
		expect(story.comments.map(c => c.author)).toEqual(['Ana Lopez', 'Sam Chen'])
		expect(story.tasks).toEqual([
			{ text: 'Add Google OAuth client', done: true },
			{ text: 'Update privacy policy', done: true },
		])
		expect(story.pullRequests).toEqual(['https://github.com/acme/web/pull/412'])
		expect(story.branches).toEqual(['sam/google-signup'])
	})

	it('pairs tasks and blockers with their status', () => {
		const invoice = stories.find(s => s.title === 'Invoice PDF export')
		expect(invoice?.blockers).toEqual([{ text: '#187000109', resolved: false }])
		expect(invoice?.tasks).toEqual([
			{ text: 'Pick a PDF library', done: true },
			{ text: 'Invoice template', done: false },
		])
		expect(invoice?.comments[0].text).toBe('We need the "Download" button,\nnot a link.')
	})

	it('reads blank estimates and iterations as null', () => {
		const icebox = stories.find(s => s.title === 'Slack notifications')
		expect(icebox).toMatchObject({ estimate: null, iteration: null, state: 'unscheduled' })
		expect(icebox?.comments).toHaveLength(3)
	})

	it('gives the same result for a CRLF file with a byte order mark', () => {
		const windows = '\uFEFF' + fixture.replace(/\n/g, '\r\n')
		expect(parsePivotalCsv(windows)).toEqual(stories)
	})
})

describe('parsePivotalCsv validation', () => {
	it('matches headers regardless of case and spacing', () => {
		const [story] = parsePivotalCsv(' title , TYPE ,current state\nHello,Bug,Started\n')
		expect(story).toMatchObject({ title: 'Hello', type: 'bug', state: 'started' })
	})

	it('treats planned as unstarted', () => {
		expect(parsePivotalCsv('Title,Type,Current State\nA,feature,planned')[0].state).toBe('unstarted')
	})

	it('reads -1 as unestimated', () => {
		expect(parsePivotalCsv('Title,Type,Current State,Estimate\nA,feature,started,-1')[0].estimate).toBeNull()
	})

	it('pairs tasks by position even when one is blank', () => {
		const [story] = parsePivotalCsv(`${HEADER}\n1,A,,feature,,started,,,,,Second task,completed\n`)
		expect(story.tasks).toEqual([{ text: 'Second task', done: true }])
	})

	const cases: Array<[string, string, RegExp]> = [
		['an empty file', '', /empty/],
		['a file without the needed columns', 'Name,Status\nA,done\n', /no "Title", "Type" or "Current State" column/],
		['a header with no rows', 'Title,Type,Current State\n', /no stories/],
		['a row without a title', 'Title,Type,Current State\n,feature,started\n', /Row 2 has no title/],
		['an unknown type', 'Title,Type,Current State\nA,spike,started\n', /Row 2 \("A"\) has an unknown type "spike"/],
		['an unknown state', 'Title,Type,Current State\nA,feature,doing\n', /unknown state "doing"/],
		['an estimate that is not a number', 'Title,Type,Current State,Estimate\nA,feature,started,big\n', /isn't a number: "big"/],
		['an unclosed quote', 'Title,Type,Current State\n"A,feature,started\n', /never closes/],
	]
	it.each(cases)('explains %s', (_name, text, message) => {
		expect(() => parsePivotalCsv(text)).toThrow(PivotalImportError)
		expect(() => parsePivotalCsv(text)).toThrow(message)
	})
})
