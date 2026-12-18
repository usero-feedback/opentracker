import { describe, expect, it } from 'vitest'
import { lineDiff } from '~/utils/line-diff'
import { describeChange } from './history-text'

describe('history lines', () => {
	it('reads like a sentence after the actor', () => {
		expect(describeChange({ field: 'points', oldValue: '2', newValue: '4' }).text).toBe('changed points 2 → 4')
		expect(describeChange({ field: 'points', oldValue: null, newValue: '1' }).text).toBe('estimated this at 1 point')
		expect(describeChange({ field: 'state', oldValue: 'started', newValue: 'finished' }).text).toBe('finished this')
		expect(describeChange({ field: 'state', oldValue: 'rejected', newValue: 'started' }).text).toBe('restarted this')
		expect(describeChange({ field: 'state', oldValue: 'unscheduled', newValue: 'unstarted' }).text).toBe('scheduled this')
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
		const hidden = { oldValue: null, newValue: null, valuesHidden: true }
		expect(describeChange({ ...hidden, field: 'owner' }).text).toBe('changed the owners')
		expect(describeChange({ ...hidden, field: 'requester' }).text).toBe('changed the requester')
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
