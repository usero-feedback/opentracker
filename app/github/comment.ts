/** Commits one comment lists; the rest are a count. */
export const MAX_LISTED = 20
const MAX_TEXT = 200
const MAX_NAME = 60

export interface Commit {
	id: string
	message: string
	author: string
}

const EMAIL = /([^\s<>@]+)@[^\s<>@]+\.\p{L}{2,}/gu
// Line breaks and other controls, and the marks that reorder text on screen
const CONTROLS = /[\p{Cc}\u200e\u200f\u202a-\u202e\u2066-\u2069]+/gu

/** Someone else's text as plain words inside a markdown line: no markup, no HTML, no mention and no email address. */
export function plainText(text: string, max: number): string {
	const line = text.slice(0, 1000).replace(CONTROLS, ' ').replace(EMAIL, '$1').trim()
	const letters = [...line]
	const cut = letters.length > max ? `${letters.slice(0, max - 1).join('')}…` : line
	return cut
		.replace(/&/g, '&amp;')
		.replace(/</g, '&lt;')
		.replace(/@/g, '&#64;')
		.replace(/[\\`*_~[\]]/g, '\\$&')
}

const firstLine = (text: string) => plainText(text.trimStart().split(/\r?\n/, 1)[0] ?? '', MAX_TEXT)

function commitLine(repoUrl: string, commit: Commit): string {
	return `[${commit.id.slice(0, 7)}](${repoUrl}/commit/${commit.id}) ${firstLine(commit.message)}, ${plainText(commit.author, MAX_NAME)}`
}

/** One comment for everything a push says about a story, oldest first; `more` counts the commits it leaves out. */
export function commitsComment(repoUrl: string, commits: readonly Commit[], more: number): string {
	const lines = commits.map(commit => commitLine(repoUrl, commit))
	if (more > 0) lines.push(`and ${more} more`)
	return lines.length === 1 ? lines[0] : lines.map(line => `- ${line}`).join('\n')
}

export function pullRequestUrl(repoUrl: string, number: number): string {
	return `${repoUrl}/pull/${number}`
}

export function pullRequestComment(repoUrl: string, pull: { number: number; title: string; author: string }): string {
	const link = `[Pull request #${pull.number}](${pullRequestUrl(repoUrl, pull.number)})`
	return `${link} ${firstLine(pull.title)}, ${plainText(pull.author, MAX_NAME)}`
}
