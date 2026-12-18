import { describe, expect, it } from 'vitest'
import { applyOwnerOps, isOwnerOpKey, ownerOpKey, parseOwnerOp, type OwnerOp } from './owner-ops'

const person = (userId: string) => ({ userId, email: `${userId}@example.com`, name: userId, initials: userId.slice(0, 2) })
const [ana, ben, left] = [person('ana'), person('ben'), person('left')]
const people = [ana, ben]
const add = (userId: string): OwnerOp => ({ type: 'addOwner', storyId: 's', userId })
const remove = (userId: string): OwnerOp => ({ type: 'removeOwner', storyId: 's', userId })

describe('applyOwnerOps', () => {
	it('shows every op on its way on top of the saved owners', () => {
		expect(applyOwnerOps([ana], people, [add('ben'), remove('ana')])).toEqual([ben])
	})

	it('keeps an owner who left the project while others change', () => {
		expect(applyOwnerOps([left], people, [add('ana')])).toEqual([left, ana])
	})

	it('does not double an owner the reload already brought', () => {
		expect(applyOwnerOps([ana], people, [add('ana')])).toEqual([ana])
		expect(applyOwnerOps([ana], people, [remove('ben')])).toEqual([ana])
	})
})

describe('owner op keys', () => {
	it('gives each person on a story their own save', () => {
		expect(ownerOpKey(add('ana'))).toBe(ownerOpKey(remove('ana')))
		expect(ownerOpKey(add('ana'))).not.toBe(ownerOpKey(add('ben')))
		expect(isOwnerOpKey(ownerOpKey(add('ana')), 's')).toBe(true)
		expect(isOwnerOpKey(ownerOpKey(add('ana')), 'other')).toBe(false)
	})

	it('ignores other submissions', () => {
		expect(parseOwnerOp({ type: 'setRequester', storyId: 's', userId: 'ana' })).toBeNull()
		expect(parseOwnerOp(add('ana'))).toEqual(add('ana'))
	})
})
