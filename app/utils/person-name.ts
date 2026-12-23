import { z } from 'zod'

/** Someone with an account; name is the one they chose, null until they do. */
export interface Person {
	email: string
	name: string | null
}

/** For team-names.server.ts, which decides who is told a name, and members.server.ts; team-names.test.ts keeps it out of anywhere else. */
export const PERSON_SELECT = { email: true, name: true } as const

/** "will" for will@example.com: what someone without a name is called, and all that MCP, REST and webhooks said before names. */
export function emailName(email: string): string {
	const at = email.indexOf('@')
	return at > 0 ? email.slice(0, at) : email
}

/** What the team sees someone called, everywhere. Never for the public. */
export function displayName({ email, name }: Person): string {
	return name ?? emailName(email)
}

/** "Sam Lee (sam@example.com)" for a chosen name, since anyone can choose any name; the name alone when it comes from the email. */
export function nameWithEmail(name: string, email: string | null | undefined): string {
	return !email || name === emailName(email) ? name : `${name} (${email})`
}

/** The same, for a tooltip over the name; none when it would say nothing new. */
export function nameTooltip(name: string | null, email: string | null | undefined): string | undefined {
	if (name === null) return undefined
	const full = nameWithEmail(name, email)
	return full === name ? undefined : full
}

export const NAME_MAX = 50

const NOT_ALLOWED = "Use letters, numbers, spaces and . , ' - only."
// No @, brackets or spaced dots: "octocat (GitHub)" and "Sam · claude code" mean something on a card
const ALLOWED = /^[\p{L}\p{M}\p{N} .,'’·-]+$/u
// ꞏ and ᐧ are letters to Unicode and look like the dot
const LOOSE_DOT = /(^| )·|·( |$)|[\uA78F\u1427]/
// What the board calls whoever made a change when it isn't naming them, and "me" in a search
const BOARD_WORDS: ReadonlySet<string> = new Set([
	'you',
	'me',
	'agent',
	'someone',
	'unknown',
	'pivotalimport',
	'import',
	'github',
	'owner',
	'member',
	'viewer',
])
const isBoardWord = (name: string) => BOARD_WORDS.has(name.toLowerCase().replace(/[^\p{L}\p{N}]/gu, ''))
// Accents piled up on one letter spill over the lines around it
const PILED_MARKS = /^\p{M}|\p{M}{4}/u

/** Any run of space or line break is one space, and characters nobody can see are gone. */
export function cleanName(text: string): string {
	return text
		.normalize('NFC')
		.replace(/\s+/gu, ' ')
		.replace(/[\p{C}\p{Default_Ignorable_Code_Point}]/gu, '')
		.replace(/ {2,}/g, ' ')
		.trim()
}

/** A name as typed, cleaned; empty means none. */
export const PersonNameSchema = z
	.string()
	.max(1000, `Use ${NAME_MAX} characters or fewer.`)
	.transform(cleanName)
	.pipe(
		z
			.string()
			.refine(name => Array.from(name).length <= NAME_MAX, `Use ${NAME_MAX} characters or fewer.`)
			.refine(
				name =>
					name === '' || (ALLOWED.test(name) && /[\p{L}\p{N}]/u.test(name) && !LOOSE_DOT.test(name) && !PILED_MARKS.test(name)),
				NOT_ALLOWED,
			)
			.refine(name => !isBoardWord(name), 'The board uses that word itself. Pick another name.'),
	)
