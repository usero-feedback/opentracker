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
	// The script makes more calls than a key may in a minute
	const wait = body.result?.isError ? /^Rate limit: .* Retry in (\d+)s/.exec(block)?.[1] : undefined
	if (wait !== undefined) {
		await new Promise(resolve => setTimeout(resolve, (Number(wait) + 1) * 1000))
		return call(name, args)
	}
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
check('finishing sets finishedAt', typeof finished.finishedAt === 'string' && back.finishedAt === null, finished)

// Since when a story waits for review: kept to delivered, gone once accepted or sent back
const reviewed = await call('create_story', { projectId, title: 'Waits for review', state: 'finished' })
const [deliveredOn, sentBackOn, againOn, acceptedOn] = [
	await call('update_story', { projectId, storyId: reviewed.id, state: 'delivered' }),
	await call('update_story', { projectId, storyId: reviewed.id, state: 'rejected' }),
	await call('update_story', { projectId, storyId: reviewed.id, state: 'delivered' }),
	await call('update_story', { projectId, storyId: reviewed.id, state: 'accepted' }),
].map(s => s.finishedAt)
check(
	'finishedAt keeps to delivered, clears on a reject, starts again after it and is null once accepted',
	typeof reviewed.finishedAt === 'string' &&
		deliveredOn === reviewed.finishedAt &&
		sentBackOn === null &&
		againOn > deliveredOn &&
		acceptedOn === null,
	{ filed: reviewed.finishedAt, deliveredOn, sentBackOn, againOn, acceptedOn },
)

const blocked = await call('update_story', { projectId, storyId: finished.id, blockedReason: 'Waiting on keys' })
check('update_story sets blockedReason', blocked.blockedReason === 'Waiting on keys', blocked)
const unblocked = await call('update_story', { projectId, storyId: finished.id, blockedReason: null })
check('blockedReason null unblocks', unblocked.blockedReason === null, unblocked)

// A story waits for another until that one is accepted
const waits = await call('create_project', { name: `smoke blockers ${Date.now()}` })
const [gated, gate] = [
	await call('create_story', { projectId: waits.id, title: 'Gated', state: 'unstarted' }),
	await call('create_story', { projectId: waits.id, title: 'Gate', state: 'unstarted' }),
]
const waiting = await call('update_story', { projectId: waits.id, storyId: gated.id, blockedBy: [gate.id] })
check('update_story sets blockedBy', waiting.blocked === true && waiting.blockedBy[0]?.number === gate.number, waiting)
const ring = await call('update_story', { projectId: waits.id, storyId: gate.id, blockedBy: [gated.id] })
check('a loop of blockers is refused', ring.error?.includes('wait for each other'), ring)
const foreign = await call('update_story', { projectId: waits.id, storyId: gate.id, blockedBy: [finished.id] })
check("another project's story can't block", typeof foreign.error === 'string', foreign)
const passed = await call('next_story', { projectId: waits.id })
check(
	'next_story passes over a waiting story and says what it waits for',
	passed.story?.id === gate.id && passed.skipped[0]?.id === gated.id && passed.skipped[0].waitsFor[0]?.id === gate.id,
	passed,
)
const stuck = await call('next_story', { projectId: waits.id })
check('next_story explains an empty answer', stuck.story === null && stuck.message.includes(`waits for #${gate.number}`), stuck)
const waitPlan = await call('get_plan', { projectId: waits.id })
check(
	'get_plan names the open blocker',
	waitPlan.currentIteration.stories.find(s => s.id === gated.id)?.blockedBy[0]?.number === gate.number,
	waitPlan.currentIteration,
)
const isBlocked = await call('list_stories', { projectId: waits.id, query: 'is:blocked' })
check('is:blocked finds a waiting story', isBlocked.totalCount === 1 && isBlocked.stories[0].id === gated.id, isBlocked)
await call('update_story', { projectId: waits.id, storyId: gate.id, state: 'accepted' })
const freed = await call('get_story', { projectId: waits.id, storyId: gated.id })
check(
	'accepting the blocker unblocks the story by itself',
	freed.blocked === false && freed.blockedBy[0]?.state === 'accepted' && freed.history.some(h => h.field === 'blocker'),
	freed,
)
const resumed = await call('next_story', { projectId: waits.id })
check('next_story then hands it out', resumed.story?.id === gated.id && resumed.skipped.length === 0, resumed)

// Closed: not being done. Off the board, found only when asked for, and back in the icebox when reopened
const closing = await call('create_project', { name: `smoke closing ${Date.now()}` })
const inClosing = { projectId: closing.id }
const unwanted = await call('create_story', { ...inClosing, title: 'Unwanted', state: 'unstarted' })
const behind = await call('create_story', { ...inClosing, title: 'Behind it', state: 'unstarted' })
await call('update_story', { ...inClosing, storyId: behind.id, blockedBy: [unwanted.id] })
const early = await call('update_story', { ...inClosing, storyId: unwanted.id, state: 'started', comment: 'Hm' })
check('comment only goes with closed', early.error?.includes('closed'), early)
const shut = await call('update_story', { ...inClosing, storyId: unwanted.id, state: 'closed', comment: 'Nobody asked' })
check('update_story closes with a comment', shut.state === 'closed' && shut.commentCount === 1, shut)
const openOnly = await call('list_stories', inClosing)
check('list_stories leaves it out', openOnly.stories.length === 1 && openOnly.stories[0].id === behind.id, openOnly)
check('a closed blocker stops blocking', openOnly.stories[0].blocked === false, openOnly.stories[0])
const missed = await call('list_stories', { ...inClosing, query: 'unwanted includedone:true' })
check('a search counts it instead', missed.totalCount === 0 && missed.closedNotShown === 1, missed)
const asked = await call('list_stories', { ...inClosing, query: 'state:closed' })
check('state:closed finds it', asked.totalCount === 1 && asked.stories[0].id === unwanted.id, asked)
const byNumber = await call('list_stories', { ...inClosing, search: `#${unwanted.number}` })
check('and so does its number', byNumber.stories[0]?.id === unwanted.id, byNumber)
const restarted = await call('update_story', { ...inClosing, storyId: unwanted.id, state: 'started' })
check('a closed story is not restarted unaware', restarted.error?.includes('unscheduled'), restarted)
const undone = await call('update_story', { ...inClosing, storyId: unwanted.id, state: 'unscheduled' })
check('unscheduled reopens it into the icebox', undone.state === 'unscheduled' && undone.iteration === null, undone)
await call('update_story', { ...inClosing, storyId: unwanted.id, state: 'accepted' })
const tooLate = await call('update_story', { ...inClosing, storyId: unwanted.id, state: 'closed' })
check('an accepted story cannot be closed', tooLate.error?.includes('accepted'), tooLate)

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

// An id finds its story first, accepted or not, above stories that only mention it
const idBoard = await call('create_project', { name: `smoke ids ${Date.now()}` })
const cited = await call('create_story', { projectId: idBoard.id, title: 'Shipped long ago', state: 'accepted' })
await call('create_story', { projectId: idBoard.id, title: `Follow up on #${cited.number}`, state: 'started' })
const byId = await call('list_stories', { projectId: idBoard.id, search: `#${cited.number}` })
check('list_stories search by id leads with that story', byId.totalCount === 2 && byId.stories[0].id === cited.id, byId)
check('a story made here has no pivotalId', cited.pivotalId === null, cited)
const open = await call('list_stories', { projectId: idBoard.id, query: 'state:started OR "shipped long"' })
check('list_stories query counts accepted matches it leaves out', open.totalCount === 1 && open.acceptedNotShown === 1, open)
const whole = await call('list_stories', { projectId: idBoard.id, query: '"shipped long" includedone:true -type:bug' })
check('list_stories query finds accepted work when asked', whole.totalCount === 1 && whole.stories[0].id === cited.id, whole)
await call('add_comment', { projectId: idBoard.id, storyId: cited.id, content: 'Renamed round_tax in app/tax.ts' })
await call('create_story', { projectId: idBoard.id, title: 'roundxtax snake_case', state: 'started' })
const named = await call('list_stories', { projectId: idBoard.id, query: 'Round_Tax app/tax.ts includedone:true' })
check('list_stories query finds a code name in a comment', named.totalCount === 1 && named.stories[0].id === cited.id, named)
const without = await call('list_stories', { projectId: idBoard.id, query: '-round_tax includedone:true' })
check('list_stories query leaves out a code name', without.totalCount === 2, without)
const literal = await Promise.all(
	['snake_case', 'round_tax'].map(search => call('list_stories', { projectId: idBoard.id, search })),
)
check('list_stories search takes a _ as itself', literal.map(l => l.totalCount).join() === '1,0', literal)
const tooMuch = await call('list_stories', { projectId: idBoard.id, query: 'word '.repeat(60) })
check('a query for too much is a readable error', typeof tooMuch.error === 'string', tooMuch)

// Epics: on a scratch project, so ranks are known
const epicBoard = await call('create_project', { name: `smoke epics ${Date.now()}` })
const billing = await call('create_epic', { projectId: epicBoard.id, name: 'billing', description: 'Money' })
check(
	'create_epic makes the epic and its label',
	billing.position === 1 && billing.stories?.total === 0 && billing.url?.endsWith(`?epic=${billing.id}`),
	billing,
)
await call('create_epic', { projectId: epicBoard.id, name: 'onboarding', position: 1 })
const inEpic = { projectId: epicBoard.id, labels: ['billing'], points: 2 }
await call('create_story', { ...inEpic, title: 'Paid', state: 'accepted' })
await call('create_story', { ...inEpic, title: 'Refund', state: 'started' })
const listedEpics = await call('list_epics', { projectId: epicBoard.id })
check(
	'list_epics gives priority order and progress',
	listedEpics.epics?.map(e => e.name).join() === 'onboarding,billing' &&
		listedEpics.epics[1].points.accepted === 2 &&
		listedEpics.epics[1].points.inProgress === 2 &&
		listedEpics.epics[1].stories.total === 2,
	listedEpics,
)
const renamed = await call('update_epic', { projectId: epicBoard.id, epicId: billing.id, name: 'payments', position: 1 })
check(
	'update_epic renames and moves',
	renamed.name === 'payments' && renamed.position === 1 && renamed.description === 'Money',
	renamed,
)
const payments = await call('list_stories', { projectId: epicBoard.id, label: 'payments' })
check(
	'renaming an epic renames its label on stories',
	payments.totalCount === 1 && payments.stories[0].labels[0] === 'payments',
	payments,
)
const twice = await call('create_epic', { projectId: epicBoard.id, name: 'Payments' })
check('a second epic with the same name is a readable error', twice.error?.includes('update_epic'), twice)

// Projected dates: a new project's velocity is 10, so each 8 point story fills a week
const plan = await call('create_project', { name: `smoke dates ${Date.now()}` })
const planned = { projectId: plan.id, state: 'unstarted' }
await call('create_epic', { projectId: plan.id, name: 'billing' })
await call('create_epic', { projectId: plan.id, name: 'empty' })
await call('create_story', { ...planned, title: 'This week', points: 8 })
const soon = await call('create_story', { ...planned, title: 'Beta', type: 'release' })
await call('create_story', { ...planned, title: 'Next week', points: 8, labels: ['billing'] })
// Due the last day of this iteration, a week before it lands
const deadline = new Date(Date.now() + 6 * 86_400_000).toISOString().slice(0, 10)
const later = await call('create_story', { ...planned, title: 'Launch', type: 'release', deadline })
await call('create_story', { projectId: plan.id, title: 'Someday', labels: ['billing'] })
const releases = (await call('list_stories', { projectId: plan.id, type: 'release' })).stories ?? []
const soonDate = releases.find(s => s.id === soon.id)?.projectedDate
const laterDate = releases.find(s => s.id === later.id)?.projectedDate
check(
	'list_stories dates each release to the end of its iteration',
	/^\d{4}-\d{2}-\d{2}$/.test(soonDate) && new Date(laterDate) - new Date(soonDate) === 7 * 86_400_000,
	releases,
)
const oneRelease = await call('get_story', { projectId: plan.id, storyId: later.id })
check('get_story gives a release the same projectedDate', oneRelease.projectedDate === laterDate, oneRelease)
const dated = (await call('list_epics', { projectId: plan.id })).epics ?? []
check(
	'list_epics dates an epic by its last planned story and counts the icebox apart',
	dated[0]?.projectedDate === laterDate && dated[0].icebox === 1 && dated[1].projectedDate === null && dated[1].icebox === 0,
	dated,
)

// The plan: the same dates, by iteration
await call('create_story', { ...planned, title: 'No points yet' })
const wholePlan = await call('get_plan', { projectId: plan.id })
const planTitles = [wholePlan.currentIteration, ...(wholePlan.futureIterations ?? [])].map(i =>
	i?.stories.map(s => s.title).join(),
)
check(
	'get_plan fills the current and next iteration in board order',
	JSON.stringify(planTitles) === '["This week,Beta","Next week,Launch,No points yet"]' &&
		wholePlan.velocity === 10 &&
		wholePlan.currentIteration.points === 8 &&
		wholePlan.currentIteration.capacity === 10 &&
		wholePlan.currentIteration.endDate === soonDate &&
		wholePlan.futureIterations[0].endDate === laterDate,
	wholePlan,
)
check(
	'get_plan gives each release the same date and says which is late',
	wholePlan.releases?.length === 2 &&
		wholePlan.releases[0].projectedDate === soonDate &&
		wholePlan.releases[0].late === null &&
		wholePlan.releases[1].projectedDate === laterDate &&
		wholePlan.releases[1].late === true &&
		wholePlan.releases[1].daysLate === 7,
	wholePlan.releases,
)
check('get_plan counts unestimated stories', wholePlan.unestimated?.count === 1 && wholePlan.notShown?.length === 0, wholePlan)
const shortPlan = await call('get_plan', { projectId: plan.id, futureIterations: 0 })
check(
	'get_plan says what a limit left out',
	shortPlan.futureIterations?.length === 0 && shortPlan.releases.length === 2 && shortPlan.notShown.length === 2,
	shortPlan,
)

// Acting on the plan: Launch comes in a week once it no longer waits for "Next week"
const nextWeek = wholePlan.futureIterations?.[0].stories[0]
const reordered = await call('reorder_story', { projectId: plan.id, storyId: nextWeek?.id, afterStoryId: later.id })
check(
	'reorder_story puts a story right after another',
	reordered.above?.id === later.id && reordered.below?.title === 'No points yet' && reordered.note === null,
	reordered,
)
const moveHistory = async storyId => {
	const { history } = await call('get_story', { projectId: plan.id, storyId })
	return history?.filter(e => e.field === 'position')
}
const [pushedBack, ...olderMoves] = (await moveHistory(nextWeek?.id)) ?? []
check(
	'get_story says who moved it, which way and next to what',
	pushedBack?.newValue === `down, below #${later.number} ${later.title}` &&
		pushedBack.oldValue !== null &&
		pushedBack.actorType === 'apiKey' &&
		olderMoves.length === 0,
	pushedBack,
)
const pulledIn = await call('get_plan', { projectId: plan.id })
check(
	'get_plan then has the release on time',
	pulledIn.releases?.[1].projectedDate === soonDate && pulledIn.releases[1].late === false,
	pulledIn.releases,
)
const iced = await call('reorder_story', { projectId: plan.id, storyId: nextWeek?.id, to: 'icebox_top' })
check('reorder_story into the icebox unschedules it', iced.story?.state === 'unscheduled' && iced.above === null, iced)
const plannedAgain = await call('reorder_story', { projectId: plan.id, storyId: nextWeek?.id, to: 'backlog_top' })
check(
	'reorder_story to the top of the backlog schedules it',
	plannedAgain.story?.state === 'unstarted' && plannedAgain.below?.title === 'This week',
	plannedAgain,
)
check('moves through the icebox stay state changes', (await moveHistory(nextWeek?.id))?.length === 1)
const twoPlaces = await call('reorder_story', { projectId: plan.id, storyId: later.id, beforeStoryId: soon.id, to: 'icebox_top' })
check('two places at once is a readable error', twoPlaces.error?.includes('exactly one'), twoPlaces)
const newDeadline = await call('update_story', { projectId: plan.id, storyId: later.id, deadline: laterDate })
check('update_story changes a deadline', newDeadline.deadline === laterDate, newDeadline)
const noDeadline = await call('update_story', { projectId: plan.id, storyId: later.id, deadline: null })
check('update_story clears a deadline', noDeadline.deadline === null, noDeadline)
const notRelease = await call('update_story', { projectId: plan.id, storyId: nextWeek?.id, deadline: laterDate })
check('a deadline on a feature is a readable error', notRelease.error?.includes('Only releases'), notRelease)
const planProject = (await call('list_projects', {})).projects?.find(p => p.id === plan.id)
check(
	'list_projects gives the velocity get_plan does, and the starting one',
	planProject?.velocity === wholePlan.velocity && planProject.initialVelocity === 10,
	planProject,
)

// Projects and moves: a scratch project per run, so the board under test only loses the stories moved out of it
const scratch = await call('create_project', { name: `smoke ${Date.now()}`, iterationLengthDays: 14 })
check(
	'create_project is private with the given iteration length',
	scratch.isPublic === false && scratch.iterationLengthDays === 14 && scratch.url?.endsWith(`/tracker/${scratch.id}`),
	scratch,
)
check('a new project uses powers of 2', JSON.stringify(scratch.pointValues) === '[0,1,2,4,8]', scratch)
const offScale = await call('create_story', { projectId: scratch.id, title: 'off scale', points: 3 })
check('points off the project scale are refused with the allowed ones', offScale.error?.includes('0, 1, 2, 4, 8'), offScale)
const bugPoints = await call('create_story', { projectId: scratch.id, title: 'bug points', type: 'bug', points: 1 })
check('points on a bug are refused unless the project estimates them', typeof bugPoints.error === 'string', bugPoints)
const madePublic = await call('update_project', { projectId: scratch.id, isPublic: true, name: `${scratch.name} public` })
check('update_project renames and makes public', madePublic.isPublic === true && madePublic.name.endsWith('public'), madePublic)
const listed = await call('list_projects', {})
check(
	'list_projects shows isPublic',
	listed.projects?.some(p => p.id === scratch.id && p.isPublic === true),
	listed,
)
check(
	'list_projects shows your role',
	listed.projects?.every(p => ['owner', 'member', 'viewer'].includes(p.role)) &&
		listed.projects?.some(p => p.id === scratch.id && p.role === 'owner'),
	listed,
)
const boardUrl = `${new URL(BASE).origin}/tracker/${scratch.id}`
const publicPage = await fetch(boardUrl)
const publicHtml = await publicPage.text()
check(
	'public board renders for a signed-out visitor, indexable and read-only',
	publicPage.status === 200 && publicHtml.includes('index, follow') && !publicHtml.includes('Add a story'),
	publicPage.status,
)
const empty = await call('update_project', { projectId: scratch.id })
check('update_project with nothing to change is an error', typeof empty.error === 'string', empty)

const note = await call('add_comment', { projectId, storyId: finished.id, content: 'Moving this' })
check('add_comment records the key user as author', typeof note.author === 'string' && note.author.length > 0, note)
check(
	'add_comment names the person and their agent',
	note.authorName?.length > 0 && note.agent?.length > 0 && finished.requestedByName === note.authorName,
	note,
)
check('stories record who filed them', typeof finished.requestedBy === 'string' && finished.requestedBy === note.author, finished)
const moved = await call('move_story', { projectId, storyId: finished.id, toProjectId: scratch.id })
check(
	'move_story keeps a finished story finished, with labels, comments and a new number',
	moved.id === finished.id &&
		moved.state === 'finished' &&
		moved.finishedAt === finished.finishedAt &&
		moved.number === 1 &&
		moved.labels.includes(labelName) &&
		moved.commentCount === 1 &&
		moved.url.includes(scratch.id),
	moved,
)
const targetLabels = await call('list_labels', { projectId: scratch.id })
check(
	'move_story creates the missing label in the target',
	targetLabels.labels?.some(l => l.name === labelName),
	targetLabels,
)
const gone = await call('get_story', { projectId, storyId: finished.id })
check('moved story is gone from the source', typeof gone.error === 'string', gone)
const movedUnstarted = await call('move_story', { projectId, storyId: release.id, toProjectId: scratch.id })
check(
	'move_story sends unstarted work to the icebox',
	movedUnstarted.state === 'unscheduled' && movedUnstarted.number === 2,
	movedUnstarted,
)
const sameProject = await call('move_story', { projectId: scratch.id, storyId: moved.id, toProjectId: scratch.id })
check('move_story into the same project is an error', typeof sameProject.error === 'string', sameProject)
await call('update_project', { projectId: scratch.id, isPublic: false })
const privateBoard = await fetch(boardUrl, { redirect: 'manual' })
check('private board sends a signed-out visitor to log in', privateBoard.status === 302, privateBoard.status)

// next_story on its own scratch project, so the queue is known
const loop = await call('create_project', { name: `smoke loop ${Date.now()}` })
const queued = await call('create_story', { projectId: loop.id, title: 'Queued', state: 'unstarted' })
const bounced = await call('create_story', { projectId: loop.id, title: 'Bounced', state: 'rejected' })
await call('add_comment', { projectId: loop.id, storyId: bounced.id, content: 'Review note' })
await call('create_story', { projectId: loop.id, title: 'Iced' })
const peek = await call('next_story', { projectId: loop.id, start: false })
check(
	'next_story peeks the rejected story first, with its review note, without starting it',
	peek.story?.id === bounced.id &&
		peek.story.state === 'rejected' &&
		peek.started === false &&
		peek.story.comments[0]?.content === 'Review note',
	peek,
)
const claims = await Promise.all([1, 2, 3].map(() => call('next_story', { projectId: loop.id })))
const claimed = claims.filter(r => r.story).map(r => r.story.id)
check(
	'3 parallel next_story calls claim the 2 stories once each, as started',
	claimed.length === 2 &&
		new Set(claimed).size === 2 &&
		claimed.includes(queued.id) &&
		claims.every(r => r.story === null || r.story.state === 'started'),
	claims,
)
const none = claims.find(r => r.story === null)
check(
	'next_story with nothing left returns a message and counts, not an error',
	typeof none?.message === 'string' && none.counts.started === 2 && none.counts.icebox === 1,
	none,
)

// Agents on the board: who started it, the proof link and the reject reason
const review = await call('create_project', { name: `smoke review ${Date.now()}` })
const agentStarted = await call('create_story', { projectId: review.id, title: 'Agent work', state: 'started' })
check(
	'a story started through the MCP records the key name and time',
	typeof agentStarted.startedBy === 'string' && agentStarted.startedBy.length > 0 && typeof agentStarted.startedAt === 'string',
	agentStarted,
)
const proofUrl = 'https://github.com/acme/web/pull/42'
const proven = await call('update_story', { projectId: review.id, storyId: agentStarted.id, state: 'delivered', proofUrl })
check(
	'update_story delivers with a proof link and keeps who started it',
	proven.state === 'delivered' && proven.proofUrl === proofUrl && proven.startedBy === agentStarted.startedBy,
	proven,
)
const badProof = await call('update_story', { projectId: review.id, storyId: agentStarted.id, proofUrl: 'javascript:alert(1)' })
check('a non-http proof link is a readable error', typeof badProof.error === 'string', badProof)
const strayReason = await call('update_story', { projectId: review.id, storyId: agentStarted.id, reason: 'x' })
check('a reason without state rejected is an error', typeof strayReason.error === 'string', strayReason)
const rejectedWithReason = await call('update_story', {
	projectId: review.id,
	storyId: agentStarted.id,
	state: 'rejected',
	reason: 'Header overlaps on phones',
})
check(
	'rejecting with a reason returns rejectionReason and leaves a comment',
	rejectedWithReason.rejectionReason === 'Header overlaps on phones' && rejectedWithReason.commentCount === 1,
	rejectedWithReason,
)
const fullRejected = await call('get_story', { projectId: review.id, storyId: agentStarted.id })
check(
	'get_story shows the "Rejected: " comment and rejectionReason',
	fullRejected.comments?.at(-1)?.content === 'Rejected: Header overlaps on phones' &&
		fullRejected.rejectionReason === 'Header overlaps on phones',
	fullRejected,
)
const rework = await call('next_story', { projectId: review.id })
check(
	'next_story claims the rejected story with its reason and the key name',
	rework.story?.id === agentStarted.id &&
		rework.story.state === 'started' &&
		rework.story.rejectionReason === 'Header overlaps on phones' &&
		rework.story.startedBy === agentStarted.startedBy,
	rework,
)
const unstartedAgain = await call('update_story', {
	projectId: review.id,
	storyId: agentStarted.id,
	state: 'unstarted',
	proofUrl: null,
})
check(
	'back to unstarted clears who started it, and proofUrl null clears the link',
	unstartedAgain.startedBy === null && unstartedAgain.startedAt === null && unstartedAgain.proofUrl === null,
	unstartedAgain,
)

// Story history: every change, newest first, with the key's name
const withHistory = await call('get_story', { projectId: review.id, storyId: agentStarted.id })
const history = withHistory.history ?? []
check(
	'get_story returns history newest first, named for the key',
	history[0]?.field === 'state' &&
		history[0]?.oldValue === 'started' &&
		history[0]?.newValue === 'unstarted' &&
		history[0]?.actor === agentStarted.startedBy &&
		history[0]?.actorType === 'apiKey' &&
		history[0]?.person === withHistory.requestedByName &&
		history.some(e => e.field === 'proofUrl' && e.oldValue === proofUrl && e.newValue === null) &&
		history.at(-1)?.field === 'created',
	history,
)

// Owners: starting makes the key's user the owner, "me" and emails set them, list_stories filters by them
const people = await call('create_project', { name: `smoke owners ${Date.now()}` })
const owned = await call('create_story', { projectId: people.id, title: 'Owned on start', state: 'started' })
const myEmail = owned.owners?.[0]
check('starting a story nobody owns makes the key user its owner', owned.owners?.length === 1 && myEmail?.includes('@'), owned)
const unowned = await call('create_story', { projectId: people.id, title: 'Nobody yet', state: 'unstarted' })
check('an unstarted story has no owners', Array.isArray(unowned.owners) && unowned.owners.length === 0, unowned)
const mine = await call('list_stories', { projectId: people.id, owner: 'me' })
check('list_stories owner "me" lists only my stories', mine.stories?.length === 1 && mine.stories[0].id === owned.id, mine)
const byEmail = await call('list_stories', { projectId: people.id, owner: myEmail })
check('list_stories by owner email matches "me"', byEmail.stories?.length === 1, byEmail)
const assigned = await call('update_story', { projectId: people.id, storyId: unowned.id, owners: ['me'], requester: 'me' })
check('update_story owners "me" sets the owner', assigned.owners?.[0] === myEmail, assigned)
const cleared = await call('update_story', { projectId: people.id, storyId: unowned.id, owners: [] })
check('owners [] clears them', cleared.owners?.length === 0, cleared)
const stranger = await call('update_story', { projectId: people.id, storyId: unowned.id, owners: ['nobody@example.invalid'] })
check(
	'an owner who is not on the project is a readable error',
	typeof stranger.error === 'string' && stranger.error.includes(myEmail),
	stranger,
)
const ownerHistory = await call('get_story', { projectId: people.id, storyId: unowned.id })
check(
	'owner changes show in history',
	ownerHistory.history?.some(e => e.field === 'owner' && e.newValue === myEmail) &&
		ownerHistory.history?.some(e => e.field === 'owner' && e.oldValue === myEmail && e.newValue === null),
	ownerHistory.history,
)

// My work: what the key's user owns in every project, newest project first, rejected first in each
const elsewhere = await call('create_project', { name: `smoke my work ${Date.now()}` })
const inHand = await call('create_story', { projectId: elsewhere.id, title: 'In hand', state: 'started' })
const sentBack = await call('create_story', { projectId: elsewhere.id, title: 'Sent back', state: 'started' })
await call('update_story', { projectId: elsewhere.id, storyId: sentBack.id, state: 'rejected', reason: 'Wrong total' })
const work = await call('my_work', {})
check(
	'my_work lists both projects with their names, rejected first',
	work.stories?.[0]?.id === sentBack.id &&
		work.stories[0].project.name === elsewhere.name &&
		work.stories[0].rejectionReason === 'Wrong total' &&
		work.stories[1]?.id === inHand.id &&
		work.stories.some(s => s.id === owned.id && s.project.id === people.id),
	work,
)
check('my_work leaves out stories I do not own', !work.stories?.some(s => s.id === unowned.id), work)
const workPage = await call('my_work', { limit: 1, offset: 1 })
check('my_work pages', workPage.returned === 1 && workPage.stories[0].id === inHand.id && workPage.hasMore === true, workPage)

console.log(failures === 0 ? '\nALL PASSED' : `\n${failures} FAILED`)
process.exit(failures === 0 ? 0 : 1)
