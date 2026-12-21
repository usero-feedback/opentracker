import type { Nodes } from 'mdast'
import { fromMarkdown } from 'mdast-util-from-markdown'

const STORY_URL = /https?:\/\/(?:www\.)?pivotaltracker\.com\/(?:story\/show|n\/projects\/\d+\/stories)\/(\d{1,20})\/?/gi
// The URL goes on: a comment's link, a query, a longer id
const GOES_ON = /^(?:[a-z0-9%&=/-]|[?#][^\s)\]>])/i
// A link inside another URL, such as an archived copy
const INSIDE_URL = /[a-z0-9/=%&?+-]$/i

/** Where the markdown is code, as [start, end) offsets. */
function codeRanges(markdown: string): Array<[number, number]> {
	const ranges: Array<[number, number]> = []
	const visit = (node: Nodes) => {
		const start = node.position?.start.offset
		const end = node.position?.end.offset
		if ((node.type === 'code' || node.type === 'inlineCode') && start !== undefined && end !== undefined)
			ranges.push([start, end])
		if ('children' in node) node.children.forEach(visit)
	}
	visit(fromMarkdown(markdown))
	return ranges
}

/** Points links to Pivotal stories at the URL given for their id. Code, and every other character, stays as written. */
export function rewriteStoryLinks(
	markdown: string,
	urlFor: (pivotalId: string) => string | undefined,
): { text: string; links: number } {
	const found = [...markdown.matchAll(STORY_URL)].flatMap(match => {
		const [link, id] = match
		const before = markdown.slice(0, match.index)
		const url = urlFor(id)
		if (url === undefined || INSIDE_URL.test(before.slice(-1)) || GOES_ON.test(markdown.slice(match.index + link.length)))
			return []
		// The import's own note of where the story came from
		return before.endsWith(`[Pivotal #${id}](`) ? [] : [{ start: match.index, end: match.index + link.length, url }]
	})
	if (found.length === 0) return { text: markdown, links: 0 }
	const code = codeRanges(markdown)
	let text = ''
	let from = 0
	let links = 0
	for (const { start, end, url } of found) {
		if (code.some(([codeStart, codeEnd]) => start >= codeStart && start < codeEnd)) continue
		text += markdown.slice(from, start) + url
		from = end
		links++
	}
	return { text: text + markdown.slice(from), links }
}
