import { describe, expect, it } from 'vitest'
import { boardAccess, canRunIntent } from './board-access'

describe('boardAccess', () => {
	const project = (isPublic: boolean) => ({ userId: 'owner', isPublic })

	it('gives the owner edit access whether or not the board is public', () => {
		expect(boardAccess(project(false), 'owner')).toBe('owner')
		expect(boardAccess(project(true), 'owner')).toBe('owner')
	})

	it('lets anyone view a public board and nobody else see a private one', () => {
		expect(boardAccess(project(true), null)).toBe('viewer')
		expect(boardAccess(project(true), 'someone')).toBe('viewer')
		expect(boardAccess(project(false), null)).toBeNull()
		expect(boardAccess(project(false), 'someone')).toBeNull()
		expect(boardAccess(null, 'owner')).toBeNull()
	})

	it('lets viewers read comments and nothing else', () => {
		expect(canRunIntent('viewer', 'getComments')).toBe(true)
		for (const intent of ['update', 'delete', 'addComment', 'setPublic', 'reorder']) {
			expect(canRunIntent('viewer', intent)).toBe(false)
			expect(canRunIntent('owner', intent)).toBe(true)
			expect(canRunIntent(null, intent)).toBe(false)
		}
		expect(canRunIntent(null, 'getComments')).toBe(false)
	})
})
