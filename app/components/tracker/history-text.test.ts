import { describe, expect, it } from 'vitest'
import { lineDiff } from '~/utils/line-diff'
import { describeChange } from './history-text'

describe('history lines', () => {
	it('reads like a sentence after the actor', () => {
		expect(describeChange({ field: 'points', oldValue: '2', newValue: '4' }).text).toBe('changed points 2 → 4')
		expect(describeChange({ field: 'points', oldValue: null, newValue: '1' }).text).toBe('estimated this at 1 point')
		expect(describeChange({ field: 'state', oldValue: 'started', newValue: 'finished' }).text).toBe('finished this')
		expect(describeChange({ field: 'state', oldValue: 'rejected', newValue: 'started' }).text).toBe('restarted this')
		expect(describeChange({ field: 'state', oldValue: 'unscheduled', newValue: 'unstarted' }).text).toBe('planned this')
		expect(describeChange({ field: 'state', oldValue: 'started', newValue: 'closed' }).text).toBe('closed this')
		expect(describeChange({ field: 'state', oldValue: 'closed', newValue: 'unscheduled' }).text).toBe('reopened this')
		expect(describeChange({ field: 'label', oldValue: 'ui', newValue: null }).text).toBe('removed label ui')
		expect(describeChange({ field: 'project', oldValue: null, newValue: null }).text).toBe('moved this here from another project')
		expect(describeChange({ field: 'description', oldValue: 'a', newValue: 'b' })).toEqual({
			text: 'edited the description',
			detail: 'lines',
		})
	})

	it('says the text changed, with nothing to open, when the values are hidden from a visitor', () => {
		const hidden = { oldValue: null, newValue: null, valuesHidden: true }
		expect(describeChange({ ...hidden, field: 'description' })).toEqual({ text: 'edited the description', detail: null })
		expect(describeChange({ ...hidden, field: 'title' })).toEqual({ text: 'renamed this', detail: null })
	})

	it('names owners and the requester to the team and only says they changed to a visitor', () => {
		expect(describeChange({ field: 'owner', oldValue: null, newValue: 'sam@example.com' }).text).toBe('added owner sam')
		expect(describeChange({ field: 'owner', oldValue: 'sam@example.com', newValue: null }).text).toBe('removed owner sam')
		expect(describeChange({ field: 'requester', oldValue: null, newValue: 'ana@example.com' }).text).toBe(
			'changed the requester to ana',
		)
		const named = { oldValue: null, newValue: 'sam@example.com', valueName: 'Sam Lee' }
		expect(describeChange({ ...named, field: 'owner' }).text).toBe('added owner Sam Lee')
		expect(describeChange({ ...named, field: 'requester' }).text).toBe('changed the requester to Sam Lee')
		const hidden = { oldValue: null, newValue: null, valuesHidden: true }
		expect(describeChange({ ...hidden, field: 'owner' }).text).toBe('changed the owners')
		expect(describeChange({ ...hidden, field: 'requester' }).text).toBe('changed the requester')
	})

	it('says which way a story moved and what it is next to, opening to show where it was', () => {
		expect(describeChange({ field: 'position', oldValue: 'below TR-12 Fix login', newValue: 'up, above TR-5 Add tax' })).toEqual({
			text: 'moved this up, above TR-5 Add tax',
			detail: 'text',
		})
		// Its neighbours stayed in the project it came from
		expect(describeChange({ field: 'position', oldValue: null, newValue: 'down' })).toEqual({
			text: 'moved this down',
			detail: null,
		})
		// An imported file can hold a value no one can read
		expect(describeChange({ field: 'position', oldValue: null, newValue: null }).text).toBe('moved this in the list')
	})

	it('still has a line for a kind of change a newer server sends', () => {
		const newer: Parameters<typeof describeChange>[0] = JSON.parse('{"field":"colour","oldValue":"red","newValue":"blue"}')
		expect(describeChange(newer)).toEqual({ text: 'changed this', detail: null })
	})

	it('says which story began or stopped blocking it, without the number for a visitor when it is from another project', () => {
		expect(describeChange({ field: 'blocker', oldValue: null, newValue: 'TR-12' }).text).toBe('added blocker TR-12')
		expect(describeChange({ field: 'blocker', oldValue: 'TR-12', newValue: null }).text).toBe('removed blocker TR-12')
		expect(describeChange({ field: 'blocker', oldValue: null, newValue: null, valuesHidden: true }).text).toBe(
			'changed the blockers',
		)
	})

	it('folds unchanged lines far from a change', () => {
		const before = ['one', 'two', 'three', 'four', 'five', '- [ ] six'].join('\n')
		const after = ['one', 'two', 'three', 'four', 'five', '- [x] six'].join('\n')
		expect(lineDiff(before, after)).toEqual([
			{ kind: 'gap', count: 4 },
			{ kind: 'same', text: 'five' },
			{ kind: 'removed', text: '- [ ] six' },
			{ kind: 'added', text: '- [x] six' },
		])
	})

	it('shows an added line between unchanged ones', () => {
		expect(lineDiff('a\nc', 'a\nb\nc')).toEqual([
			{ kind: 'same', text: 'a' },
			{ kind: 'added', text: 'b' },
			{ kind: 'same', text: 'c' },
		])
	})
})
