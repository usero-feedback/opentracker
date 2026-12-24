import { searchTerms, type SearchNode } from '~/utils/search-query'

export type FoundIn = 'elsewhere' | 'its description' | 'a label' | 'its description and a label' | 'a comment'

const contains = (within: string, text: string) => within.toLowerCase().includes(text.toLowerCase())

/** Whether the words of a search are met. Everything else in it was the server's to check, so it counts as met. */
function hasWords(node: SearchNode, isMet: (text: string, titleOnly: boolean) => boolean): boolean {
	if (node.kind === 'and') return node.nodes.every(n => hasWords(n, isMet))
	if (node.kind === 'or') return node.nodes.some(n => hasWords(n, isMet))
	return node.kind !== 'text' || isMet(node.text, node.in === 'title')
}

/** Whether a story's title shows why a search found it. A typed % or _ may have matched any character there. */
export function titleShows(root: SearchNode | null, title: string): boolean {
	const loosely = (text: string) =>
		new RegExp(text.replace(/[\\^$.*+?()[\]{}|]/g, '\\$&').replace(/[%_]/g, '.'), 'isu').test(title)
	return root === null || hasWords(root, loosely)
}

/** Where else a search found it; null when its title shows it, or when the board can't tell. 'elsewhere' until its description has loaded. */
export function foundIn(
	root: SearchNode | null,
	{ title, description, labels }: { title: string; description: string | null; labels: readonly { name: string }[] },
): FoundIn | null {
	if (root === null || titleShows(root, title)) return null
	if (description === null) return 'elsewhere'
	const inLabel = (text: string) => labels.some(l => contains(l.name, text))
	const met = (inDescription: boolean, orLabel: boolean) =>
		hasWords(
			root,
			(text, titleOnly) =>
				contains(title, text) || (!titleOnly && ((inDescription && contains(description, text)) || (orLabel && inLabel(text)))),
		)
	if (met(true, false)) return 'its description'
	if (met(false, true)) return 'a label'
	if (met(true, true)) return 'its description and a label'
	return searchTerms(root).some(({ term }) => term.kind === 'text' && /[%_]/.test(term.text)) ? null : 'a comment'
}
