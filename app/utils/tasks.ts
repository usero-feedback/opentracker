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

/** "2/5" data for the collapsed card; null when the story has no tasks. */
export function taskProgress(description: string): { done: number; total: number } | null {
	const tasks = parseTasks(description)
	if (tasks.length === 0) return null
	return { done: tasks.filter(t => t.done).length, total: tasks.length }
}

/** Ticks or unticks the task on that line; anything that isn't a task line is left alone. */
export function setTaskDone(description: string, line: number, done: boolean): string {
	if (!parseTasks(description).some(t => t.line === line)) return description
	const lines = description.split('\n')
	lines[line] = lines[line].replace(TASK_LINE_PREFIX, `$1${done ? 'x' : ' '}$3`)
	return lines.join('\n')
}
