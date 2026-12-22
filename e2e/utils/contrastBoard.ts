import { LABEL_COLORS } from '../../app/utils/label-colors'

// Colours people bring from elsewhere: too dark, too bright, grey, short and see-through
export const HARD_COLORS = [
	'#000000',
	'#1f2937',
	'#000080',
	'#800000',
	'#0000ff',
	'#4b0082',
	'#888888',
	'#ffff00',
	'#ffffff',
	'#f00',
	'#33669980',
]

const DAY = 24 * 60 * 60 * 1000
const iso = (days: number) => new Date(Date.now() + days * DAY).toISOString()

const DESCRIPTION = `Some **bold** text, a [link](https://example.com), \`code\` and a list:

- [x] done task
- [ ] open task

> a quote

1. first
2. second

\`\`\`
const total = 1
\`\`\``

/** A project file with every kind of card and label colour, for the import on /tracker/new. */
export function contrastBoard(owner: string) {
	const colors = [...LABEL_COLORS, ...HARD_COLORS]
	const labels = colors.map((color, i) => ({ id: `l${i}`, name: `label ${color.slice(1)}`, color }))
	const names = labels.map(l => l.name)
	let number = 0
	const story = (title: string, state: string, more: Record<string, unknown> = {}) => {
		number += 1
		const accepted = state === 'accepted'
		const isStarted = !['unscheduled', 'unstarted'].includes(state)
		return {
			id: `s${number}`,
			number,
			type: 'feature',
			title,
			description: '',
			state,
			points: 2,
			priority: false,
			iteration: accepted ? 1 : state === 'unscheduled' ? null : 3,
			position: number * 1000,
			labels: [] as string[],
			deadline: null,
			blockedReason: null,
			blockedBy: [] as number[],
			proofUrl: null,
			requester: owner,
			owners: [owner],
			startedBy: null,
			createdAt: iso(-20),
			updatedAt: iso(-1),
			acceptedAt: accepted ? iso(-18) : null,
			startedAt: isStarted ? iso(-3) : null,
			comments: [] as unknown[],
			history: [] as unknown[],
			...more,
		}
	}
	const comment = (id: string, body: string) => ({ id, author: owner, body, createdAt: iso(-2) })
	const stories = [
		story('Everything on one card', 'started', {
			description: DESCRIPTION,
			labels: names.slice(0, 8),
			blockedReason: 'Waiting for the bank',
			// One still open and one accepted
			blockedBy: [2, 11],
			startedBy: 'Claude Code',
			startedAt: iso(-0.02),
			comments: [comment('c1', 'A comment with `code` and a [link](https://example.com)'), comment('c2', 'Another')],
			history: [
				{ at: iso(-4), actor: owner, actorType: 'person', field: 'title', from: 'Everything', to: 'Everything on one card' },
				{ at: iso(-3), actor: 'Claude Code', actorType: 'agent', field: 'state', from: 'unstarted', to: 'started' },
				{ at: iso(-2), actor: owner, actorType: 'person', field: 'description', from: 'one\ntwo\nthree', to: 'one\n2\nthree' },
			],
		}),
		story('Every other label colour', 'unstarted', { labels: names.slice(8) }),
		story('A finished bug', 'finished', { blockedBy: [11], type: 'bug', points: null, proofUrl: 'https://example.com/pull/1' }),
		story('A delivered story', 'delivered', { proofUrl: 'https://example.com/pull/2', owners: [] }),
		story('A rejected chore', 'rejected', { type: 'chore', points: null }),
		story('A story with every task done', 'unstarted', { description: '- [x] one\n- [x] two', points: null }),
		story('A late release', 'unstarted', {
			type: 'release',
			points: null,
			deadline: iso(-2).slice(0, 10),
			labels: names.slice(0, 2),
		}),
		story('A release in time', 'unstarted', { type: 'release', points: null, deadline: iso(300).slice(0, 10) }),
		story('An idea', 'unscheduled', { labels: names.slice(3, 6) }),
		story('An idea without points', 'unscheduled', { points: null }),
		story('An accepted story', 'accepted', {
			labels: names.slice(0, 3),
			comments: [comment('c3', 'Done')],
			acceptedAt: iso(-0.1),
			iteration: 3,
		}),
		story('An accepted bug', 'accepted', { type: 'bug', points: null, labels: names.slice(8, 11) }),
	]
	return {
		format: 'opentracker-export',
		version: 1,
		exportedAt: iso(0),
		project: {
			id: 'contrast',
			name: 'Readable',
			velocity: 10,
			velocityOverride: null,
			iterationLength: 7,
			nextStoryNumber: number + 1,
			isPublic: false,
			createdAt: iso(-20),
		},
		labels,
		epics: names
			.slice(6, 11)
			.map((label, i) => ({ id: `e${i}`, label, description: i === 0 ? 'What this epic is for' : null, createdAt: iso(-10) })),
		stories,
	}
}
