/** What a mention asks for, weakest first. A plain mention only links. */
const ACTIONS = ['mention', 'start', 'finish', 'deliver'] as const
export type Action = (typeof ACTIONS)[number]

const rank = (action: Action) => ACTIONS.indexOf(action)

export function furthestFirst(a: { action: Action }, b: { action: Action }): number {
	return rank(b.action) - rank(a.action)
}

export function furthest(actions: readonly Action[]): Action {
	return ACTIONS[Math.max(0, ...actions.map(rank))]
}

// Pivotal's verbs, in the forms its users type
const VERBS: ReadonlyMap<string, Action> = new Map([
	...['finish', 'finishes', 'finished', 'fix', 'fixes', 'fixed', 'complete', 'completes', 'completed'].map(
		verb => [verb, 'finish'] as const,
	),
	...['deliver', 'delivers', 'delivered'].map(verb => [verb, 'deliver'] as const),
])

// Not followed by "(", which makes it a markdown link to something else
const BRACKET = /\[([^[\]\n]*)\](?!\()/g
const MAX_NUMBER = 2 ** 31 - 1

/** The stories and what to do with them, or null when it holds anything besides ids and one verb. */
function readBracket(content: string): { numbers: number[]; action: Action } | null {
	const numbers: number[] = []
	const actions: Action[] = []
	for (const word of content.split(/[\s,&:]+/)) {
		if (word === '' || word.toLowerCase() === 'and') continue
		const id = /^#(\d{1,10})$/.exec(word)
		const verb = VERBS.get(word.toLowerCase())
		if (id) numbers.push(Number(id[1]))
		else if (verb) actions.push(verb)
		else return null
	}
	if (actions.length > 1) return null
	// Pivotal started a story that wasn't, on a commit that only names it
	return { numbers: numbers.filter(n => n > 0 && n <= MAX_NUMBER), action: actions[0] ?? 'start' }
}

// The message a revert undoes, quoted on any line: a merge commit puts it below its own title, a squash in a list. Up to the quote
// that ends a line, or a squash's "(#7)" after it, since GitHub breaks a long title in two
const REVERT = /^[^\S\n]*(?:[*-][^\S\n]+)?Revert\s+"[\s\S]*?(?:"(?:[^\S\n]*\(#\d+\))?[^\S\n]*$|$(?![\s\S]))/gim

/** Every story a commit message or pull request names, with the furthest thing asked of it. */
export function parseMentions(text: string): Map<number, Action> {
	const mentions = new Map<number, Action>()
	const read = (part: string, isUndone: boolean) => {
		for (const [, content] of part.matchAll(BRACKET)) {
			const found = readBracket(content)
			for (const number of found?.numbers ?? []) {
				const action = isUndone ? 'mention' : (found?.action ?? 'mention')
				mentions.set(number, furthest([mentions.get(number) ?? 'mention', action]))
			}
		}
	}
	for (const [undone] of text.matchAll(REVERT)) read(undone, true)
	read(text.replace(REVERT, ' '), false)
	return mentions
}

/** A pull request's title and body, without the template hints and code samples that only show the syntax. */
export function pullRequestText(title: string, body: string | null): string {
	const written = (body ?? '')
		.replace(/<!--[\s\S]*?(?:-->|$)/g, ' ')
		.replace(/```[\s\S]*?(?:```|$)/g, ' ')
		.replace(/`[^`\n]*`/g, ' ')
	return `${title}\n${written}`
}
