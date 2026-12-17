import { describe, expect, it } from 'vitest'
import { applyLabelOps, labelOptions, parseLabelOp } from './label-ops'

const ui = { id: 'l1', name: 'ui', color: '#60a5fa' }
const api = { id: 'l2', name: 'api', color: '#34d399' }
const all = [api, ui]

describe('applyLabelOps', () => {
	it('adds and removes existing labels', () => {
		expect(applyLabelOps([ui], all, [{ type: 'addLabel', storyId: 's', labelId: 'l2' }])).toEqual([ui, api])
		expect(applyLabelOps([ui, api], all, [{ type: 'removeLabel', storyId: 's', labelId: 'l1' }])).toEqual([api])
	})

	it('shows a created label as pending until the server has it', () => {
		const [label] = applyLabelOps([], all, [{ type: 'createLabel', storyId: 's', name: '  Needs   design ' }])
		expect(label).toMatchObject({ id: 'pending:needs design', name: 'Needs design' })
		// The CSV export joins labels with commas, so a name can't hold one
		expect(applyLabelOps([], all, [{ type: 'createLabel', storyId: 's', name: 'q1,launch' }])[0].name).toBe('q1 launch')
	})

	it('reuses a label whose name only differs by case', () => {
		expect(applyLabelOps([], all, [{ type: 'createLabel', storyId: 's', name: 'UI' }])).toEqual([ui])
	})
})

describe('labelOptions', () => {
	it('offers create only when no label has that name', () => {
		expect(labelOptions('des', all, [])).toEqual([{ kind: 'create', name: 'des', color: expect.any(String) }])
		expect(labelOptions('UI', all, [])).toEqual([{ kind: 'existing', label: ui }])
	})

	it('hides labels already on the story and lists prefix matches first', () => {
		const apiKeys = { id: 'l3', name: 'keys api', color: '#fff' }
		expect(labelOptions('', all, [ui])).toEqual([{ kind: 'existing', label: api }])
		expect(labelOptions('api', [apiKeys, api], []).map(o => (o.kind === 'existing' ? o.label.name : o.name))).toEqual([
			'api',
			'keys api',
		])
	})
})

describe('parseLabelOp', () => {
	it('ignores other submissions', () => {
		expect(parseLabelOp({ type: 'update', storyId: 's' })).toBeNull()
		expect(parseLabelOp({ type: 'createLabel', storyId: 's', name: 'x' })).toEqual({
			type: 'createLabel',
			storyId: 's',
			name: 'x',
		})
	})
})
