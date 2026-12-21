import { describe, expect, it } from 'vitest'
import { buildChangelogRss, buildSitemap } from '~/blog/feeds'
import { groupByWeek, parseChangelog } from './changelog'
import { changelogDays } from './content.server'

describe('changelog.md', () => {
	const days = changelogDays()

	it('can be read, and nothing in it is dated in the future', () => {
		expect(days.length).toBeGreaterThan(0)
		// A day ahead of UTC, since entries are dated where they are written
		const tomorrow = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString().slice(0, 10)
		expect(days.filter(day => day.date > tomorrow)).toEqual([])
	})

	it('is plain text, without markdown or long dashes', () => {
		const lines = days.flatMap(day => day.changes)
		expect(lines.filter(line => /[`*—–]|\]\(|--/.test(line))).toEqual([])
	})
})

describe('parseChangelog', () => {
	it('skips the note at the top and keeps the order written', () => {
		expect(parseChangelog('<!--\n## 2026-12-31\n- an example\n-->\n\n## 2026-12-21\n\n- One\n- Two\n')).toEqual([
			{ date: '2026-12-21', changes: ['One', 'Two'] },
		])
	})

	it('joins a change Prettier wrapped', () => {
		expect(parseChangelog('## 2026-12-21\n\n- One long\n  change\n- Two')[0]?.changes).toEqual(['One long change', 'Two'])
	})

	it.each([
		['a wrapped line with nothing before it', '## 2026-12-21\n  One'],
		['a line that would not show', '## 2026-12-21\n- One\nTwo'],
		['a change before any date', '- One'],
		['a date that does not exist', '## 2026-02-31\n- One'],
		['a day with nothing under it', '## 2026-12-21\n## 2026-12-20\n- One'],
		['dates out of order', '## 2026-12-20\n- One\n## 2026-12-21\n- Two'],
		['the same day twice', '## 2026-12-21\n- One\n## 2026-12-21\n- Two'],
	])('refuses %s', (_, markdown) => {
		expect(() => parseChangelog(markdown)).toThrow()
	})
})

describe('groupByWeek', () => {
	it('starts weeks on Monday, across a new year too', () => {
		const day = (date: string) => ({ date, changes: ['x'] })
		const weeks = groupByWeek([day('2027-01-03'), day('2026-12-28'), day('2026-12-27'), day('2026-12-21')])
		expect(weeks.map(week => [week.monday, week.days.length])).toEqual([
			['2026-12-28', 2],
			['2026-12-21', 2],
		])
	})
})

describe('feeds', () => {
	const days = [
		{ date: '2026-12-21', changes: ['Drag & drop', 'Two'] },
		{ date: '2026-12-19', changes: ['Three'] },
	]

	it('sends one feed item a day, linked to its place on the page', () => {
		const rss = buildChangelogRss(days)
		expect(rss.match(/<item>/g)).toHaveLength(2)
		expect(rss).toContain('<title>21 December 2026</title>')
		expect(rss).toContain('https://tracker.usero.io/changelog#2026-12-21')
		// HTML inside XML, so the ampersand is escaped twice
		expect(rss).toContain('&lt;ul&gt;&lt;li&gt;Drag &amp;amp; drop&lt;/li&gt;&lt;li&gt;Two&lt;/li&gt;&lt;/ul&gt;')
	})

	it('puts the page in the sitemap with the date of the newest entry', () => {
		expect(buildSitemap([], days)).toContain('<loc>https://tracker.usero.io/changelog</loc>\n    <lastmod>2026-12-21</lastmod>')
	})
})
