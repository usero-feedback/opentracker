// Tasks are markdown checkbox lines ("- [ ] ship it", "- [x] done") in a story's description
const TASK_LINE = /^(\s*[-*+] \[)([ xX])(\] .*)$/
const TASK_LINE_PREFIX = /^(\s*[-*+] \[)([ xX])(\])/
const FENCE = /^\s*(```|~~~)/

export interface Task {
	/** Zero-based line index in the description */
	line: number
	done: boolean
	text: string
}

export function parseTasks(description: string): Task[] {
	const tasks: Task[] = []
	let inFence = false
	description.split('\n').forEach((raw, line) => {
		if (FENCE.test(raw)) inFence = !inFence
		if (inFence) return
		const match = TASK_LINE.exec(raw.replace(/\r$/, ''))
		if (match) tasks.push({ line, done: match[2] !== ' ', text: match[3].slice(2).trim() })
	})
	return tasks
}

export interface TaskProgress {
	done: number
	total: number
}

/** "2/5" data for the collapsed card; null when the story has no tasks. */
export function taskProgress(description: string): TaskProgress | null {
	const tasks = parseTasks(description)
	if (tasks.length === 0) return null
	return { done: tasks.filter(t => t.done).length, total: tasks.length }
}

/** Re-applies ticks saved since `base` (theirs) onto an edit of `base` (mine); any other change underneath leaves mine as written. */
export function keepTheirTicks(base: string, theirs: string, mine: string): string {
	if (theirs === base) return mine
	const baseTasks = parseTasks(base)
	const ticks = parseTasks(theirs).filter(t => baseTasks.some(b => b.line === t.line && b.text === t.text && b.done !== t.done))
	if (ticks.reduce((text, t) => setTaskDone(text, t.line, t.done), base) !== theirs) return mine
	const mineTasks = parseTasks(mine)
	const claimed = new Set<number>()
	let merged = mine
	for (const tick of ticks) {
		// The same task, still as it was in base (the edit didn't tick it itself), nearest to where it was
		const match = mineTasks
			.filter(m => m.text === tick.text && m.done !== tick.done && !claimed.has(m.line))
			.sort((a, b) => Math.abs(a.line - tick.line) - Math.abs(b.line - tick.line))[0]
		if (!match) continue
		claimed.add(match.line)
		merged = setTaskDone(merged, match.line, tick.done)
	}
	return merged
}

/** Ticks or unticks the task on that line; anything that isn't a task line is left alone. */
export function setTaskDone(description: string, line: number, done: boolean): string {
	if (!parseTasks(description).some(t => t.line === line)) return description
	const lines = description.split('\n')
	lines[line] = lines[line].replace(TASK_LINE_PREFIX, `$1${done ? 'x' : ' '}$3`)
	return lines.join('\n')
}
