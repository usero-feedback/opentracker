import { defaultLabelColor, findLabelByName, normaliseLabelName } from '~/utils/label-colors'
import type { Label } from './types'

export type LabelOp =
	| { type: 'addLabel'; storyId: string; labelId: string }
	| { type: 'removeLabel'; storyId: string; labelId: string }
	| { type: 'createLabel'; storyId: string; name: string }

export function parseLabelOp(data: Record<string, unknown>): LabelOp | null {
	const { type, storyId, labelId, name } = data
	if (typeof storyId !== 'string') return null
	if ((type === 'addLabel' || type === 'removeLabel') && typeof labelId === 'string') return { type, storyId, labelId }
	if (type === 'createLabel' && typeof name === 'string') return { type, storyId, name }
	return null
}

// The story's labels as they will be once the in-flight ops land
export function applyLabelOps(labels: Label[], allLabels: Label[], ops: LabelOp[]): Label[] {
	let result = [...labels]
	for (const op of ops) {
		if (op.type === 'removeLabel') {
			result = result.filter(l => l.id !== op.labelId)
		} else if (op.type === 'addLabel') {
			const label = allLabels.find(l => l.id === op.labelId)
			if (label && !result.some(l => l.id === label.id)) result.push(label)
		} else {
			const existing = findLabelByName(allLabels, op.name)
			if (existing) {
				if (!result.some(l => l.id === existing.id)) result.push(existing)
			} else if (!findLabelByName(result, op.name)) {
				const name = normaliseLabelName(op.name)
				result.push({ id: `pending:${name.toLowerCase()}`, name, color: defaultLabelColor(name) })
			}
		}
	}
	return result
}

export type LabelOption = { kind: 'existing'; label: Label } | { kind: 'create'; name: string; color: string }

export function labelOptions(query: string, allLabels: Label[], onStory: Label[]): LabelOption[] {
	const q = normaliseLabelName(query).toLowerCase()
	const available = allLabels.filter(l => !onStory.some(s => s.id === l.id))
	const matches: LabelOption[] = available
		.filter(l => l.name.toLowerCase().includes(q))
		.sort((a, b) => Number(b.name.toLowerCase().startsWith(q)) - Number(a.name.toLowerCase().startsWith(q)))
		.map(label => ({ kind: 'existing', label }))
	if (q && !findLabelByName(allLabels, query)) {
		const name = normaliseLabelName(query)
		matches.push({ kind: 'create', name, color: defaultLabelColor(name) })
	}
	return matches
}
