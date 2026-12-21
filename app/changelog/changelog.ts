export type ChangelogDay = {
	// YYYY-MM-DD
	date: string
	changes: string[]
}

export type ChangelogWeek = {
	/** The Monday it starts on */
	monday: string
	days: ChangelogDay[]
}

/** Reads changelog.md. Throws on anything it wouldn't show, so a typo fails the tests instead of losing a line. */
export function parseChangelog(markdown: string): ChangelogDay[] {
	const days: ChangelogDay[] = []
	for (const line of markdown.replace(/<!--[\s\S]*?-->/g, '').split('\n')) {
		if (line.trim() === '') continue
		const date = /^## (\d{4}-\d{2}-\d{2})$/.exec(line)?.[1]
		const change = /^- (\S.*)$/.exec(line)?.[1]
		// Prettier wraps a long change onto an indented line
		const wrapped = /^ {2}(\S.*)$/.exec(line)?.[1]
		const day = days.at(-1)
		if (date !== undefined) {
			const real = new Date(`${date}T00:00:00Z`)
			if (Number.isNaN(real.getTime()) || real.toISOString().slice(0, 10) !== date) throw new Error(`Not a real date: ${date}`)
			if (day && date >= day.date) throw new Error(`${date} must come before ${day.date}: newest first, one heading a day`)
			days.push({ date, changes: [] })
		} else if (change !== undefined && day) {
			day.changes.push(change)
		} else if (wrapped !== undefined && day && day.changes.length > 0) {
			day.changes.push(`${day.changes.pop()} ${wrapped}`)
		} else {
			throw new Error(`Expected "## YYYY-MM-DD" or "- a change", got: ${line}`)
		}
	}
	const empty = days.find(day => day.changes.length === 0)
	if (empty) throw new Error(`Nothing under ${empty.date}`)
	return days
}

function mondayOf(date: string): string {
	const day = new Date(`${date}T00:00:00Z`)
	day.setUTCDate(day.getUTCDate() - ((day.getUTCDay() + 6) % 7))
	return day.toISOString().slice(0, 10)
}

export function groupByWeek(days: ChangelogDay[]): ChangelogWeek[] {
	const weeks: ChangelogWeek[] = []
	for (const day of days) {
		const monday = mondayOf(day.date)
		const week = weeks.at(-1)
		if (week?.monday === monday) week.days.push(day)
		else weeks.push({ monday, days: [day] })
	}
	return weeks
}
