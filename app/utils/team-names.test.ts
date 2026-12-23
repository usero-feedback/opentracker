import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, it } from 'vitest'

const APP = join(import.meta.dirname, '..')
const sources = readdirSync(APP, { recursive: true, encoding: 'utf8' })
	.filter(file => /\.tsx?$/.test(file) && !/\.test\.tsx?$/.test(file))
	.map(file => ({ file, code: readFileSync(join(APP, file), 'utf8') }))

it('chosen names are read in three places only: for a project’s team, the members list and invites, and yourself', () => {
	const selecting = sources.filter(({ code }) => code.includes('PERSON_SELECT')).map(({ file }) => file)
	expect(selecting.sort()).toEqual(['utils/members.server.ts', 'utils/person-name.ts', 'utils/team-names.server.ts'])
	// A new read of someone's name goes through loadTeam, which knows who may be told it
	const relation = /\b(user|author|requestedBy|invitedBy): \{ select: \{[^}]*\bname: true/
	expect(sources.filter(({ code }) => relation.test(code)).map(({ file }) => file)).toEqual([])
	const account = /\.user\s*\.find\w+\((?:(?!select)[^;])*select: \{[^{}]*\bname: true/
	const own = sources.filter(({ code }) => account.test(code)).map(({ file }) => file)
	expect(own.sort()).toEqual(['routes/_.profile.tsx', 'utils/session.server.ts'])
})
