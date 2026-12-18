import { describe, expect, it } from 'vitest'
import { ACTION_INTENTS } from '~/routes/tracker.$projectId'
import {
	boardAccess,
	canEdit,
	canManage,
	canRunIntent,
	displayName,
	OWNER_INTENTS,
	READ_INTENTS,
	seesNames,
} from './board-access'

const project = (isPublic: boolean, role?: string) => ({ isPublic, members: role ? [{ role }] : [] })

describe('boardAccess', () => {
	it('takes a member’s role whether or not the board is public', () => {
		for (const role of ['owner', 'member', 'viewer'] as const) {
			expect(boardAccess(project(false, role))).toBe(role)
			expect(boardAccess(project(true, role))).toBe(role)
		}
	})

	it('lets anyone read a public board and nobody else see a private one', () => {
		expect(boardAccess(project(true))).toBe('public')
		expect(boardAccess(project(false))).toBeNull()
		expect(boardAccess(null)).toBeNull()
	})

	it('treats an unknown stored role as no membership', () => {
		expect(boardAccess(project(false, 'admin'))).toBeNull()
		expect(boardAccess(project(true, 'admin'))).toBe('public')
	})
})

describe('what each level may do', () => {
	const levels = ['owner', 'member', 'viewer', 'public', null] as const

	it('runs every board intent by the matrix: reads for all, sharing for owners, the rest for owners and members', () => {
		for (const intent of ACTION_INTENTS) {
			for (const access of levels) {
				const expected =
					access === null
						? false
						: READ_INTENTS.has(intent)
							? true
							: OWNER_INTENTS.has(intent)
								? access === 'owner'
								: access === 'owner' || access === 'member'
				expect(canRunIntent(access, intent), `${access} ${intent}`).toBe(expected)
			}
		}
	})

	it('names the intents that are not ordinary writes', () => {
		expect([...READ_INTENTS]).toEqual(['getComments'])
		expect([...OWNER_INTENTS]).toEqual(['setPublic'])
		for (const intent of [...READ_INTENTS, ...OWNER_INTENTS]) expect(ACTION_INTENTS).toContain(intent)
	})

	it('lets owners and members edit, owners manage, and everyone but the public see names', () => {
		expect(levels.map(canEdit)).toEqual([true, true, false, false, false])
		expect(levels.map(canManage)).toEqual([true, false, false, false, false])
		expect((['owner', 'member', 'viewer', 'public'] as const).map(seesNames)).toEqual([true, true, true, false])
	})
})

describe('displayName', () => {
	it('is the part before the @', () => {
		expect(displayName('Pip.Smith@Example.com')).toBe('Pip.Smith')
		expect(displayName('no-at-sign')).toBe('no-at-sign')
	})
})
