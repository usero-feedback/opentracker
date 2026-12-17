// MCP smoke test: node scripts/mcp-smoke.mjs <mcp-url> <api-key> <projectId>
// Writes test stories and a label into that project, so point it at a local dev project, never a real board.
const [BASE, KEY, projectId] = process.argv.slice(2)
if (!BASE || !KEY || !projectId) {
	console.error('usage: node scripts/mcp-smoke.mjs <mcp-url> <api-key> <projectId>')
	process.exit(2)
}
let id = 0
let failures = 0

async function call(name, args) {
	const res = await fetch(BASE, {
		method: 'POST',
		headers: {
			Authorization: `Bearer ${KEY}`,
			'Content-Type': 'application/json',
			Accept: 'application/json, text/event-stream',
		},
		body: JSON.stringify({ jsonrpc: '2.0', id: ++id, method: 'tools/call', params: { name, arguments: args } }),
	})
	const body = await res.json()
	const block = body.result?.content?.[0]?.text
	if (body.result?.isError) return { error: block }
	return JSON.parse(block)
}

function check(label, cond, detail) {
	if (cond) console.log(`ok   ${label}`)
	else {
		failures++
		console.log(`FAIL ${label}`, detail ?? '')
	}
}

const labelName = `smoke-${Date.now()}`
const label = await call('create_label', { projectId, name: labelName })
check('create_label creates', label.created === true && /^#[0-9a-f]{6}$/.test(label.color), label)
const again = await call('create_label', { projectId, name: labelName, color: '#000000' })
check('create_label is idempotent', again.created === false && again.id === label.id, again)
const labels = await call('list_labels', { projectId })
check(
	'list_labels shows it',
	labels.labels?.some(l => l.name === labelName),
	labels,
)

const started = await call('create_story', {
	projectId,
	title: 'Started on create',
	state: 'started',
	labels: [labelName],
	points: 2,
})
check(
	'create_story into started',
	started.state === 'started' && started.iteration === 1 && started.labels[0] === labelName,
	started,
)
const icebox = await call('create_story', { projectId, title: 'Icebox default' })
check('create_story default is icebox', icebox.state === 'unscheduled' && icebox.iteration === null, icebox)
const release = await call('create_story', {
	projectId,
	title: 'Release',
	type: 'release',
	deadline: '2026-12-20',
	state: 'unstarted',
})
check(
	'release into unstarted',
	release.state === 'unstarted' && release.iteration === 1 && release.deadline === '2026-12-20',
	release,
)

const before = (await call('list_stories', { projectId, state: 'unstarted' })).totalCount
const parallel = await Promise.all(
	Array.from({ length: 8 }, (_, i) => call('create_story', { projectId, title: `Parallel ${i}`, state: 'unstarted' })),
)
const numbers = parallel.map(s => s.number)
check('8 parallel creates all succeed with distinct numbers', parallel.every(s => s.id) && new Set(numbers).size === 8, parallel)
const after = (await call('list_stories', { projectId, state: 'unstarted' })).totalCount
check('list_stories sees all 8', after === before + 8, { before, after })

const accepted = await call('update_story', { projectId, storyId: icebox.id, state: 'accepted' })
check(
	'icebox to accepted sets the current iteration and acceptedAt',
	accepted.state === 'accepted' && accepted.iteration === 1 && typeof accepted.acceptedAt === 'string',
	accepted,
)
const reopened = await call('update_story', { projectId, storyId: icebox.id, state: 'started' })
check('leaving accepted clears acceptedAt', reopened.state === 'started' && reopened.acceptedAt === null, reopened)
const back = await call('update_story', { projectId, storyId: started.id, state: 'unscheduled' })
check('back to icebox clears the iteration', back.state === 'unscheduled' && back.iteration === null, back)
const finished = await call('update_story', { projectId, storyId: started.id, state: 'finished' })
check('icebox to finished', finished.state === 'finished' && finished.iteration === 1, finished)

await call('create_story', { projectId, title: 'Icebox tail' })
const board = await call('list_stories', { projectId, limit: 200 })
const firstIcebox = board.stories.findIndex(s => s.state === 'unscheduled')
check(
	'list_stories returns Current before the icebox',
	firstIcebox > 0 && board.stories.slice(firstIcebox).every(s => s.state === 'unscheduled'),
	board.stories.map(s => s.state),
)
const paged = await call('list_stories', { projectId, limit: 3, offset: Math.max(0, firstIcebox - 1) })
check(
	'list_stories pages across Current and the icebox',
	paged.stories[0]?.id === board.stories[firstIcebox - 1]?.id && paged.stories[1]?.id === board.stories[firstIcebox]?.id,
	paged.stories.map(s => s.title),
)

const unknown = await call('create_story', { projectId, title: 'x', labels: ['nope'] })
check('unknown label is a readable error', typeof unknown.error === 'string' && unknown.error.includes('create_label'), unknown)

console.log(failures === 0 ? '\nALL PASSED' : `\n${failures} FAILED`)
process.exit(failures === 0 ? 0 : 1)
