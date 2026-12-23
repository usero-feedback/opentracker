import { describe, expect, it } from 'vitest'
import { matchesQuery } from '~/components/tracker/PeoplePicker'
import { isGitHubName } from '~/github/actor'
import { called, emailInitials, initialsOf } from './owners'
import { displayName, emailName, NAME_MAX, nameTooltip, nameWithEmail, PersonNameSchema } from './person-name'
import { isPersonNamed } from './story-search.server'

const saved = (typed: string) => PersonNameSchema.safeParse(typed).data
const refusal = (typed: string) => PersonNameSchema.safeParse(typed).error?.issues[0].message

describe('what someone is called', () => {
	it('is their name, or the part of the email before the @', () => {
		expect(displayName({ email: 'sam.lee84@example.com', name: null })).toBe('sam.lee84')
		expect(displayName({ email: 'sam.lee84@example.com', name: 'Sam Lee' })).toBe('Sam Lee')
		expect(emailName('Pip.Smith@Example.com')).toBe('Pip.Smith')
		expect(emailName('no-at-sign')).toBe('no-at-sign')
	})

	it('comes with the email only when they chose it, so nothing changes for anyone without one', () => {
		expect(nameWithEmail('Sam Lee', 'sam@example.com')).toBe('Sam Lee (sam@example.com)')
		expect(nameWithEmail('sam', 'sam@example.com')).toBe('sam')
		// Someone calling themselves by another member's email name
		expect(nameTooltip('ana', 'mallory@example.com')).toBe('ana (mallory@example.com)')
		expect(nameTooltip('ana', 'ana@example.com')).toBeUndefined()
		// A page newer than the data it was sent
		expect(nameTooltip('ana', undefined)).toBeUndefined()
		expect(nameTooltip(null, null)).toBeUndefined()
	})

	it('gives the first and last word’s initials', () => {
		const initials = (name: string | null) => initialsOf({ email: 'pip.reed@example.com', name })
		expect(initials(null)).toBe('PR')
		expect(initials('Sam')).toBe('SA')
		expect(initials('Mary Ann van Lee')).toBe('ML')
		expect(initials('Jean-Luc')).toBe('JL')
		expect(initials('é')).toBe('É')
		expect(initials('李小龙')).toBe('李小')
		expect(initials("'Sam' .Lee")).toBe('SL')
		expect(emailInitials('pip.reed@example.com')).toBe('PR')
	})
})

describe('a name as typed', () => {
	it('is trimmed, on one line, and has nothing invisible in it', () => {
		expect(saved('  Sam   Lee ')).toBe('Sam Lee')
		expect(saved('Sam\r\n\tLee\u2028')).toBe('Sam Lee')
		expect(saved('S\u200Ba\u202Em\u2066 \u00ADLee\uFEFF\u0000')).toBe('Sam Lee')
		expect(saved('Sam \u3164 Lee')).toBe('Sam Lee')
		expect(saved(' \u200B\u3164 ')).toBe('')
		expect(saved('Zoe\u0308')).toBe('Zoë')
	})

	it.each(['Sam', "Siobhán O'Brien", 'D’Arcy', 'J.R.R. Tolkien', 'Jean-Luc', 'King, Jr.', '李小龙', 'राम', 'Gal·la', 'Sam 2'])(
		'can be %s',
		name => expect(saved(name)).toBe(name),
	)

	it.each([
		'<b>Sam</b>',
		'[Sam](https://example.com)',
		'ana@example.com',
		'octocat (GitHub)',
		'Sam · claude code',
		'· Sam',
		'Sam \uA78F claude code',
		'Sam\u1427claude code',
		'...',
		'\u0301Sam',
		'S\u0316\u0317\u0318\u0319am',
		'Sam 🎿',
	])('can’t be %s', name => expect(refusal(name)).toBe("Use letters, numbers, spaces and . , ' - only."))

	it.each([
		'You',
		'agent',
		'Pivotal import',
		'PIVOTAL-IMPORT',
		'Someone.',
		'GitHub',
		'Owner',
		'member',
		'Viewer',
		'Me',
		'Unknown',
	])('can’t be %s, which the board says itself', name =>
		expect(refusal(name)).toBe('The board uses that word itself. Pick another name.'),
	)

	it('can hold one of those words', () => {
		for (const name of ['You Li', 'Agent Smith', 'Mei']) expect(saved(name)).toBe(name)
	})

	it(`holds ${NAME_MAX} characters, counted as people do`, () => {
		expect(saved('𠮷'.repeat(NAME_MAX))).toBe('𠮷'.repeat(NAME_MAX))
		expect(refusal('a'.repeat(NAME_MAX + 1))).toBe('Use 50 characters or fewer.')
		expect(refusal('a'.repeat(100_000))).toBe('Use 50 characters or fewer.')
	})

	it('never passes for a GitHub login', () => {
		expect(isGitHubName('octocat (GitHub)')).toBe(true)
		expect(saved('octocat (GitHub)')).toBeUndefined()
	})
})

describe('finding someone', () => {
	const sam = { email: 'sl84@example.com', name: 'Sam Lee' }

	it('takes the name, any word of it, its initials, and the email as before', () => {
		for (const typed of ['Sam Lee', 'sam', 'lee', 'SL', 'sl84', 'sl', 'sl84@example.com']) {
			expect(isPersonNamed(sam.email, called(sam), typed), typed).toBe(true)
		}
		for (const typed of ['am', 'example', 'Sam Smith']) {
			expect(isPersonNamed(sam.email, called(sam), typed), typed).toBe(false)
		}
	})

	it('does the same in the owner and requester pickers', () => {
		for (const typed of ['', 'sam l', 'sl8', 'sl84@ex']) expect(matchesQuery(sam, typed), typed).toBe(true)
		for (const typed of ['example', 'ana']) expect(matchesQuery(sam, typed), typed).toBe(false)
	})
})
