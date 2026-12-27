// Two projects, the people on them, and every way to change them at random, for board-changes.test.ts
import { AsyncLocalStorage } from 'node:async_hooks'
import { createHmac } from 'node:crypto'
import type { PrismaClient } from '@prisma/client'
import type { AppLoadContext } from 'react-router'
import { canTransition } from '~/components/tracker'
import type { BoardChanges, TrackerLoaderData } from '~/components/tracker/types'
import { flushProjectChanges } from '~/live/announce.server'
import { changedMessage, parseLiveMessage, type LiveMessage, type NumberedChange } from '~/live/messages'
import { servesPatches } from '~/live/patching'
import { MCP_TOOLS } from '~/mcp/registry'
import type { McpContext } from '~/mcp/types'
import { action as inviteAction } from '~/routes/_.invite.$token'
import { action as githubAction } from '~/routes/api.github.$projectId'
import { action as restAction } from '~/routes/api.projects.$projectId.stories'
import { action as boardAction, loader as boardLoader, type ACTION_INTENTS } from '~/routes/tracker.$projectId'
import { loader as changedLoader } from '~/routes/tracker.$projectId_.changed'
import { action as membersAction } from '~/routes/tracker.$projectId_.members'
import { action as settingsAction } from '~/routes/tracker.$projectId_.settings'
import { action as importAction } from '~/routes/tracker.import'
import { apiKeyStorageFields } from '~/utils/api-auth.server'
import { getPrisma } from '~/utils/db.server'
import { jsonToFormData } from '~/utils/deserialise'
import { createInvite } from '~/utils/members.server'
import { createImportToken } from '~/utils/pivotal-import/import-token'
import { namesStory, type StoryParam } from '~/utils/story-link'
import { parseTasks } from '~/utils/tasks'
import { sessionCookie, testContext } from './context'
import { pullPayload, pushPayload, type Repo } from './github-payloads'
import { runTool } from './mcp'

const DAY = 24 * 60 * 60 * 1000
const SECRET = 'test-session-secret'
const KEY = 'lt_random'
/** The most changes `together` makes. */
export const AT_ONCE = 3
export const PROJECTS = ['main', 'other'] as const
export type ProjectId = (typeof PROJECTS)[number]
/** null is a visitor who isn't signed in */
export type Who = 'ana' | 'vic' | null

/** Numbers that look random and come out the same for the same seed. */
export function seeded(seed: number): () => number {
	let state = seed >>> 0
	return () => {
		state = (state + 0x6d2b79f5) >>> 0
		let t = state
		t = Math.imul(t ^ (t >>> 15), t | 1)
		t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
		return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32
	}
}

/** A request to make, and the name of the kind of change it is. */
export type Send = () => Promise<unknown>
type Kind = (story: PickStory) => Promise<Send | null>
type StoryRow = Awaited<ReturnType<typeof readStories>>[number]
type PickStory = (fits?: (story: StoryRow) => boolean) => Promise<StoryRow | null>

const readStories = (prisma: PrismaClient, projectId: string) =>
	prisma.story.findMany({
		where: { projectId },
		orderBy: { number: 'asc' },
		include: { labels: true, owners: true, blockedBy: true, events: { select: { id: true, field: true } } },
	})

export async function createWorld(prisma: PrismaClient, db: unknown, random: () => number) {
	const chance = (odds: number) => random() < odds
	const pick = <T>(list: readonly T[]): T => list[Math.floor(random() * list.length)]
	const some = <T>(list: readonly T[], most = 3): T[] => list.filter(() => chance(0.5)).slice(0, most)
	let made = 0
	const words = (what: string) => `${what} ${++made} ${pick(['billing', 'login', 'charts', 'export', 'search'])}`

	// One context for every read and one for each write made at once, as more would each start a Prisma client
	const reading = testContext(db)
	const writers = Array.from({ length: AT_ONCE }, () => testContext(db))
	const turn = new AsyncLocalStorage<number>()
	const writing = () => writers[turn.getStore() ?? 0]
	const later: Promise<unknown>[] = []
	let told: Array<{ projectId: string; message: LiveMessage }> = []
	const board = (projectId: string) => ({
		changed: async (change?: NumberedChange) => {
			const message = parseLiveMessage(changedMessage(change))
			if (!message) throw new Error('A tab could not read the message')
			told.push({ projectId, message })
		},
		revokeUser: async () => 0,
		revokeViewers: async () => 0,
	})
	for (const { cloudflare } of writers) {
		Object.assign(cloudflare.env, { BOARD_LIVE: { idFromName: (name: string) => name, get: board } })
		cloudflare.ctx.waitUntil = work => void later.push(work)
	}

	const people = Object.fromEntries(
		await Promise.all(
			['ana', 'bo', 'dee', 'vic'].map(async name => {
				const user = await prisma.user.create({
					data: { email: `${name}@example.com`, password: 'x', name: name === 'dee' ? null : `${name} Lee` },
				})
				return [name, { id: user.id, email: user.email, cookie: await sessionCookie(reading, user) }] as const
			}),
		),
	)
	const { ana, bo, dee, vic } = people
	const key = await prisma.apiKey.create({ data: { name: 'claude', userId: ana.id, ...(await apiKeyStorageFields(KEY)) } })
	const mcp = (): McpContext => ({
		context: writing(),
		prisma: getPrisma({ context: writing() }),
		request: new Request('http://localhost/mcp', { method: 'POST' }),
		user: { id: ana.id, email: ana.email, apiKey: { id: key.id, name: key.name } },
		dashboardUrl: 'http://localhost',
	})

	const STATES = ['unstarted', 'unscheduled', 'started', 'accepted', 'finished', 'unscheduled', 'delivered', 'rejected', 'closed']
	for (const [p, projectId] of PROJECTS.entries()) {
		const size = p === 0 ? 27 : 9
		await prisma.project.create({
			data: {
				id: projectId,
				name: projectId,
				userId: ana.id,
				isPublic: true,
				nextStoryNumber: size + 1,
				pivotalIdsFrom: null,
				// In the middle of an iteration, so none ends while the test runs
				createdAt: new Date(Date.now() - 31.5 * DAY),
				members: {
					create: [
						{ userId: ana.id, role: 'owner' },
						{ userId: bo.id, role: 'member' },
						{ userId: dee.id, role: 'member' },
						{ userId: vic.id, role: 'viewer' },
					],
				},
			},
		})
		for (const name of ['ui', 'api', 'docs']) await prisma.label.create({ data: { id: `${projectId}-${name}`, projectId, name } })
		await prisma.epic.create({ data: { projectId, labelId: `${projectId}-ui`, position: 1 } })
		// Accepted together, changed together, owned from the same moment and two to a position, as an import can leave them
		const together = new Date()
		const isTied = (n: number) => n % 3 === 0
		for (let n = 1; n <= size; n++) {
			const state = isTied(n) && n > 12 && n % 2 ? 'accepted' : STATES[n % STATES.length]
			// Every other accepted one from before this iteration, so on no list
			const acceptedAt = state === 'accepted' ? new Date(together.getTime() - (n % 2 ? 0.5 : 12) * DAY) : null
			await prisma.story.create({
				data: {
					id: `${projectId}-s${n}`,
					projectId,
					number: n,
					title: `Story ${n}`,
					description: `About ${n}\n- [x] one\n- [ ] two`,
					type: pick(['feature', 'feature', 'bug', 'chore']),
					state,
					points: pick([null, 1, 2]),
					iteration: state === 'unscheduled' ? null : 5,
					position: Math.ceil(n / 2),
					acceptedAt,
					updatedAt: together,
					startedAt: state === 'started' ? new Date() : null,
					startedByKeyId: state === 'started' ? key.id : null,
					requestedById: pick([ana, bo, dee]).id,
					proofUrl: chance(0.3) ? 'https://github.com/acme/web/pull/1' : null,
					labels: { create: some(['ui', 'api', 'docs']).map(name => ({ labelId: `${projectId}-${name}` })) },
					owners: { create: some([dee, bo, ana]).map(person => ({ userId: person.id, createdAt: together })) },
					comments: { create: [{ content: 'Hi', authorId: bo.id }] },
				},
			})
		}
		for (const [story, blocker] of [
			[1, 5],
			[2, 5],
			[5, 7],
			[6, 1],
			[8, 3],
		])
			await prisma.storyBlocker.create({
				data: { projectId, storyId: `${projectId}-s${story}`, blockerId: `${projectId}-s${blocker}` },
			})
	}

	const request = (path: string, body: Record<string, unknown>, who: string) =>
		new Request(`http://localhost${path}`, {
			method: 'POST',
			headers: { Cookie: people[who].cookie },
			body: jsonToFormData(body),
		})
	const params = { projectId: 'main' }
	const act = (body: Record<string, unknown>, who = pick(['ana', 'bo'])) =>
		boardAction({ request: request('/tracker/main', body, who), params, context: writing() })
	const members = (body: Record<string, unknown>, who = 'ana') =>
		membersAction({ request: request('/tracker/main/members', body, who), params, context: writing() })
	const settings = (body: Record<string, unknown>) =>
		settingsAction({ request: request('/tracker/main/settings', body, 'ana'), params, context: writing() })
	const importInto = async (body: Record<string, unknown>) =>
		importAction({
			request: request(
				'/tracker/import',
				{ ...body, projectId: 'main', importToken: await createImportToken(SECRET, ana.id, 'main') },
				'ana',
			),
			params: {},
			context: writing(),
		})
	const tool = (name: string, args: Record<string, unknown>) => {
		const found = MCP_TOOLS.find(t => t.name === name)
		if (!found) throw new Error(`No tool ${name}`)
		return runTool(found, name === 'create_project' ? args : { projectId: 'main', ...args }, mcp())
	}
	const secretOf = async () => {
		const answer = await settings({ type: 'connectGitHub' })
		if (answer instanceof Response || answer.data.type !== 'githubSecret') throw new Error('GitHub is not connected')
		return answer.data.secret
	}
	const github = await secretOf()
	const deliver = (event: 'push' | 'pull_request', payload: object) => {
		const body = JSON.stringify(payload)
		const headers = {
			'Content-Type': 'application/json',
			'X-GitHub-Event': event,
			'X-Hub-Signature-256': `sha256=${createHmac('sha256', github).update(body).digest('hex')}`,
		}
		return githubAction({
			request: new Request('http://localhost/api/github/main', { method: 'POST', headers, body }),
			params,
			context: writing(),
		})
	}
	let isRepoPrivate = false
	const repo = (): Repo => ({ isPrivate: isRepoPrivate })

	const labels = () => prisma.label.findMany({ where: { projectId: 'main' }, orderBy: { name: 'asc' } })
	const epics = () => prisma.epic.findMany({ where: { projectId: 'main' }, orderBy: { position: 'asc' } })
	const isOpen = (s: StoryRow) => s.state !== 'accepted' && s.state !== 'closed'
	const columnOf = (s: StoryRow) => (s.state === 'unscheduled' ? 'icebox' : 'current')
	const onStory =
		(make: (story: StoryRow) => Record<string, unknown> | null, fits?: (story: StoryRow) => boolean): Kind =>
		async pickStory => {
			const story = await pickStory(fits)
			const body = story && make(story)
			return body ? () => act(body) : null
		}
	const withTool =
		(
			name: string,
			make: (story: StoryRow) => Promise<Record<string, unknown> | null>,
			fits?: (story: StoryRow) => boolean,
		): Kind =>
		async pickStory => {
			const story = await pickStory(fits)
			const args = story && (await make(story))
			return args ? () => tool(name, args) : null
		}

	const boardKinds: Record<(typeof ACTION_INTENTS)[number], Kind> = {
		transition: onStory(
			({ id, state }) => {
				const actions = ['start', 'finish', 'deliver', 'accept', 'reject', 'restart'].filter(a =>
					canTransition(state as 'started', a),
				)
				const action = pick(actions)
				return { type: 'transition', storyId: id, action, reason: action === 'reject' ? words('Because') : undefined }
			},
			s => isOpen(s),
		),
		togglePriority: onStory(({ id }) => ({ type: 'togglePriority', storyId: id })),
		create: async () => () =>
			act({
				type: 'create',
				title: words('New'),
				storyType: pick(['feature', 'bug', 'chore', 'release']),
				description: chance(0.5) ? '- [ ] first' : undefined,
				iterationId: chance(0.5) ? '5' : undefined,
			}),
		delete: onStory(({ id }) => ({ type: 'delete', storyId: id })),
		update: onStory(story => {
			const title = words('Renamed')
			const fields = pick([
				{ title },
				{ title, baseTitle: story.title },
				{ description: `${words('Words')}\n- [ ] two`, baseDescription: story.description },
				{ storyType: pick(['feature', 'bug', 'chore', 'release']) },
				{ storyType: 'feature', points: pick(['0', '1', '2']) },
				{ storyType: 'release', deadline: '2027-01-15' },
				{ proofUrl: 'https://github.com/acme/web/pull/2' },
				...(isOpen(story)
					? [{ state: pick(['unscheduled', 'unstarted', 'started', 'finished', 'delivered', 'accepted', 'rejected']) }]
					: []),
			])
			return { type: 'update', storyId: story.id, ...fields }
		}),
		toggleTask: onStory(
			({ id, description }) => {
				const task = pick(parseTasks(description))
				return { type: 'toggleTask', storyId: id, line: task.line, text: task.text, done: !task.done }
			},
			s => parseTasks(s.description).length > 0,
		),
		addLabel: async pickStory => {
			const label = pick(await labels())
			const story = await pickStory(s => !s.labels.some(l => l.labelId === label.id))
			return story ? () => act({ type: 'addLabel', storyId: story.id, labelId: label.id }) : null
		},
		removeLabel: onStory(
			s => ({ type: 'removeLabel', storyId: s.id, labelId: pick(s.labels).labelId }),
			s => s.labels.length > 0,
		),
		createLabel: onStory(({ id }) => ({ type: 'createLabel', storyId: id, name: words('label') })),
		reorder: async pickStory => {
			const story = await pickStory(isOpen)
			const near = await pickStory(s => isOpen(s) && s.id !== story?.id)
			if (!story || !near) return null
			const column = columnOf(near)
			const side = chance(0.5) ? { above: [near.id], below: [] } : { above: [], below: [near.id] }
			const spot = { from: columnOf(story), ...side, at: near.position }
			return () => act({ type: 'reorder', storyId: story.id, column, ...(chance(0.2) ? { order: near.position } : spot) })
		},
		setVelocity: async () => () => act({ type: 'setVelocity', velocity: chance(0.5) ? null : 1 + Math.floor(random() * 20) }),
		addComment: onStory(({ id }) => ({ type: 'addComment', storyId: id, content: words('Comment') })),
		close: onStory(({ id }) => ({ type: 'close', storyId: id, content: chance(0.5) ? words('No') : undefined }), isOpen),
		reopen: onStory(
			({ id }) => ({ type: 'reopen', storyId: id }),
			s => s.state === 'closed',
		),
		setPublic: async () => {
			const { isPublic } = await prisma.project.findUniqueOrThrow({ where: { id: 'main' }, select: { isPublic: true } })
			return () => act({ type: 'setPublic', isPublic: !isPublic }, 'ana')
		},
		setBlocked: onStory(s => ({ type: 'setBlocked', storyId: s.id, reason: s.blockedReason === null ? words('Waiting') : null })),
		addBlocker: async pickStory => {
			const story = await pickStory()
			const blocker = await pickStory(s => s.id !== story?.id)
			return story && blocker ? () => act({ type: 'addBlocker', storyId: story.id, blocker: `#${blocker.number}` }) : null
		},
		removeBlocker: onStory(
			s => ({ type: 'removeBlocker', storyId: s.id, blockerId: pick(s.blockedBy).blockerId }),
			s => s.blockedBy.length > 0,
		),
		revert: onStory(
			s => ({ type: 'revert', eventId: pick(s.events.filter(e => e.field !== 'position' && e.field !== 'created')).id }),
			s => s.events.some(e => e.field !== 'position' && e.field !== 'created'),
		),
		addOwner: onStory(
			s => ({ type: 'addOwner', storyId: s.id, userId: pick([ana, bo].filter(p => !s.owners.some(o => o.userId === p.id))).id }),
			s => [ana, bo].some(p => !s.owners.some(o => o.userId === p.id)),
		),
		removeOwner: onStory(
			s => ({ type: 'removeOwner', storyId: s.id, userId: pick(s.owners).userId }),
			s => s.owners.length > 0,
		),
		setRequester: onStory(({ id }) => ({ type: 'setRequester', storyId: id, userId: pick([ana, bo, vic]).id })),
		createEpic: async () => () => act({ type: 'createEpic', name: words('Epic') }),
		updateEpic: async () => {
			const epic = (await epics()).at(-1)
			return epic ? () => act({ type: 'updateEpic', epicId: epic.id, name: words('Epic') }) : null
		},
		deleteEpic: async () => {
			const epic = (await epics()).at(-1)
			return epic ? () => act({ type: 'deleteEpic', epicId: epic.id }) : null
		},
	}

	const toolKinds: Record<string, Kind> = {
		create_story: async () => () =>
			tool('create_story', {
				title: words('Filed'),
				state: pick(['unscheduled', 'unstarted', 'started', 'accepted']),
				labels: ['api'],
				owners: chance(0.5) ? ['me'] : undefined,
			}),
		update_story: withTool('update_story', async story => {
			const all = await readStories(prisma, 'main')
			const fields = pick([
				{ title: words('Retitled') },
				{ labels: some(await labels()).map(l => l.name) },
				{ owners: some([ana.email, bo.email]) },
				{ requester: bo.email },
				{ blockedBy: some(all.filter(s => s.id !== story.id && !s.blockedBy.length)).map(s => s.id) },
				{ blockedReason: words('Stuck') },
				...(isOpen(story)
					? [
							{ state: 'started' },
							{ state: 'accepted' },
							{ state: 'rejected', reason: words('Redo') },
							{ state: 'closed', comment: words('Never') },
						]
					: story.state === 'accepted'
						? [{ state: pick(['started', 'unscheduled']) }, { points: 2, type: 'feature' }]
						: [{ state: 'unscheduled' }]),
			])
			return { storyId: story.id, ...fields }
		}),
		reorder_story: async pickStory => {
			const story = await pickStory(isOpen)
			const near = await pickStory(s => isOpen(s) && s.id !== story?.id)
			if (!story || !near) return null
			const place = pick([{ beforeStoryId: near.id }, { afterStoryId: near.id }, { to: 'backlog_top' }, { to: 'icebox_bottom' }])
			return () => tool('reorder_story', { storyId: story.id, ...place })
		},
		add_comment: withTool('add_comment', async ({ id }) => ({ storyId: id, content: words('Note') })),
		create_label: async () => () => tool('create_label', { name: words('tag') }),
		create_epic: async () => () => tool('create_epic', { name: words('Plan') }),
		update_epic: async () => {
			const epic = (await epics()).at(-1)
			return epic ? () => tool('update_epic', { epicId: epic.id, position: 1 }) : null
		},
		move_story: async pickStory => {
			if (chance(0.4)) {
				const back = pick(await readStories(prisma, 'other'))
				return () => tool('move_story', { projectId: 'other', storyId: back.id, toProjectId: 'main' })
			}
			const story = await pickStory()
			return story ? () => tool('move_story', { storyId: story.id, toProjectId: 'other' }) : null
		},
		next_story: async () => () => tool('next_story', {}),
		update_project: async () => () => tool('update_project', { name: words('Project') }),
		create_project: async () => () => tool('create_project', { name: words('Side') }),
	}

	const isAccepted = (s: StoryRow) => s.state === 'accepted'
	const otherKinds: Record<string, Kind> = {
		// Rare by chance, and each changes more than the story itself: velocity, or its neighbours
		'accepted story taken back': withTool(
			'update_story',
			async ({ id }) => ({ storyId: id, state: pick(['started', 'unscheduled']) }),
			isAccepted,
		),
		'accepted story deleted': onStory(({ id }) => ({ type: 'delete', storyId: id }), isAccepted),
		'accepted story moved away': withTool('move_story', async ({ id }) => ({ storyId: id, toProjectId: 'other' }), isAccepted),
		'accepted story estimated': withTool(
			'update_story',
			async ({ id, points }) => ({ storyId: id, type: 'feature', points: points === 2 ? 1 : 2 }),
			isAccepted,
		),
		'drop between two at one position': async () => {
			const [a, b, moving] = (await readStories(prisma, 'main')).filter(s => s.state === 'unscheduled')
			const drop = { type: 'reorder', column: 'icebox' }
			return async () => {
				if (!moving) return Response.error()
				await act({ ...drop, storyId: a.id, order: b.position })
				return act({ ...drop, storyId: moving.id, from: 'icebox', above: [a.id], below: [b.id], at: b.position })
			}
		},
		'REST create': async () => () =>
			restAction({
				request: new Request('http://localhost/api/projects/main/stories', {
					method: 'POST',
					headers: { Authorization: `Bearer ${KEY}`, 'Content-Type': 'application/json' },
					body: JSON.stringify({ title: words('Posted'), labels: ['docs'] }),
				}),
				params,
				context: writing(),
			}),
		push: async pickStory => {
			const named = [await pickStory(), await pickStory()].flatMap(s => (s ? [`[${pick(['', 'Finishes '])}#${s.number}]`] : []))
			return () =>
				deliver(
					'push',
					pushPayload(
						named.map(name => `${name} ${words('Commit')}`),
						{ repo: repo() },
					),
				)
		},
		'pull request': async pickStory => {
			const story = await pickStory()
			const number = 100 + ++made
			const opened = pullPayload('opened', { title: `[#${story?.number}] ${words('Pull')}`, number, repo: repo() })
			const merged = pullPayload('closed', { title: `[Finishes #${story?.number}]`, number, merged: true, repo: repo() })
			return story ? () => deliver('pull_request', pick([opened, merged])) : null
		},
		'repository turns private or public': async () => () => {
			isRepoPrivate = !isRepoPrivate
			return deliver('push', pushPayload([], { repo: repo() }))
		},
		// Off the project, or back on it: what they own and what they are called changes on every card
		'member leaves or joins': async () => {
			const key = { projectId_userId: { projectId: 'main', userId: dee.id } }
			if (await prisma.projectMember.findUnique({ where: key }))
				return pick([() => members({ type: 'remove', userId: dee.id }), () => members({ type: 'leave' }, 'dee')])
			const invite = await createInvite(prisma, {
				projectId: 'main',
				email: dee.email,
				role: 'member',
				invitedBy: { id: ana.id, sessionVersion: 0 },
				secret: SECRET,
			})
			if (!invite.ok) throw new Error(invite.error)
			return () =>
				inviteAction({
					request: request(`/invite/${invite.token}`, {}, 'dee'),
					params: { token: invite.token },
					context: writing(),
				})
		},
		'member turns viewer': async () => {
			const { role } = await prisma.projectMember.findUniqueOrThrow({
				where: { projectId_userId: { projectId: 'main', userId: bo.id } },
			})
			// Bo has to be able to save again before the next change
			return async () => {
				const answer = await members({ type: 'changeRole', userId: bo.id, role: role === 'member' ? 'viewer' : 'member' })
				await members({ type: 'changeRole', userId: bo.id, role: 'member' })
				return answer
			}
		},
		settings: async () => {
			const { velocityWindow, estimateBugsAndChores } = await prisma.project.findUniqueOrThrow({ where: { id: 'main' } })
			const change = chance(0.5)
				? { velocityWindow: (velocityWindow % 4) + 1, base: { velocityWindow } }
				: { estimateBugsAndChores: !estimateBugsAndChores, base: { estimateBugsAndChores } }
			return () => settings({ type: 'save', ...change })
		},
		'import stories': async () => {
			const { nextStoryNumber } = await prisma.project.findUniqueOrThrow({ where: { id: 'main' } })
			await prisma.project.update({ where: { id: 'main' }, data: { nextStoryNumber: nextStoryNumber + 2 } })
			const state = pick(['unscheduled', 'accepted', 'accepted'])
			// Alike in all but their numbers, as an import can leave them
			const stories = [nextStoryNumber + 1, nextStoryNumber].map(number => ({
				number,
				title: words('Imported'),
				description: '',
				type: 'feature',
				state,
				points: 1,
				priority: false,
				position: nextStoryNumber,
				deadline: null,
				createdAt: null,
				acceptedAt: null,
				labels: ['api', words('old')],
				comments: [],
			}))
			return () => importInto({ type: 'stories', stories })
		},
		// Moves no date, so a story that shares both with another goes on sharing them
		'comment on an accepted story': withTool(
			'add_comment',
			async ({ id }) => ({ storyId: id, content: words('Shipped') }),
			isAccepted,
		),
		'import blockers': async pickStory => {
			const [a, b] = [await pickStory(), await pickStory()]
			return a && b ? () => importInto({ type: 'blockers', blockers: [{ story: a.number, blockedBy: b.number }] }) : null
		},
	}

	const kinds = new Map<string, Kind>([
		...Object.entries(boardKinds).map(([name, kind]) => [`board ${name}`, kind] as const),
		...Object.entries(toolKinds).map(([name, kind]) => [`MCP ${name}`, kind] as const),
		...Object.entries(otherKinds),
	])

	async function settle(): Promise<void> {
		while (later.length > 0) await Promise.all(later.splice(0))
	}
	await settle()

	/** `aims` are the stories it is made to, when it can be made to one of them. */
	async function prepared(name: string, aims: readonly StoryParam[] = []): Promise<Send | null> {
		const all = await readStories(prisma, 'main')
		const send = await kinds.get(name)?.(async (fits = () => true) => {
			const fitting = all.filter(fits)
			const aimed = fitting.filter(story => aims.some(link => namesStory(link)(story)))
			return aimed.length > 0 ? pick(aimed) : fitting.length > 0 ? pick(fitting) : null
		})
		return send ?? null
	}

	return {
		kinds: [...kinds.keys()],
		pick,
		chance,
		/** Makes one change of this kind as its request would, and says whether it went through and what boards were told. */
		async change(name: string, aims: readonly StoryParam[] = []): Promise<{ landed: boolean; told: typeof told }> {
			const send = await prepared(name, aims)
			if (!send) return { landed: false, told: [] }
			told = []
			const answer = await send().catch((thrown: unknown) => {
				if (thrown instanceof Response) return thrown
				throw thrown
			})
			flushProjectChanges(writing())
			await settle()
			return { landed: wentThrough(answer), told }
		},
		/** Makes these at the same time, each its own request. Any may fail halfway: it still tells the boards, as the Worker does. */
		async together(names: readonly string[]): Promise<{ failed: number; told: typeof told }> {
			const sends: Send[] = []
			for (const name of names.slice(0, AT_ONCE)) {
				const send = await prepared(name)
				if (send) sends.push(send)
			}
			told = []
			let failed = 0
			await Promise.all(
				sends.map((send, i) =>
					turn.run(i, async () => {
						const answer = await send().catch((thrown: unknown) => (thrown instanceof Response ? thrown : { error: thrown }))
						if (!wentThrough(answer)) failed++
						flushProjectChanges(writers[i])
					}),
				),
			)
			await settle()
			return { failed, told }
		},
		/** A closed or an accepted story, which only a link can open. */
		async offBoard(projectId: string): Promise<{ id: string; number: number } | null> {
			const where = { projectId, state: { in: ['closed', 'accepted'] } }
			const stories = await prisma.story.findMany({ where, select: { id: true, number: true }, orderBy: { number: 'asc' } })
			return stories.length > 0 ? pick(stories) : null
		},
		/** The board as this person's browser would load it now; null when they may not. */
		async load(projectId: string, who: Who, search: string): Promise<TrackerLoaderData | null> {
			const answer = await read(boardLoader, `/tracker/${projectId}${search}`, projectId, who, reading)
			return answer instanceof Response ? null : answer.data
		},
		/** What /changed says of these stories to that board; null while it is turned off. */
		async ask(projectId: string, who: Who, search: string, ids: readonly string[]): Promise<BoardChanges | null> {
			const query = new URLSearchParams(ids.map(id => ['id', id]))
			const story = new URLSearchParams(search).get('story')
			if (story !== null) query.set('story', story)
			const answer = await read(changedLoader, `/tracker/${projectId}/changed?${query}`, projectId, who, reading)
			if (answer instanceof Response && answer.status === 404 && !servesPatches(projectId)) return null
			if (answer instanceof Response) throw new Error(`/changed answered ${answer.status}`)
			return answer
		},
	}

	async function read<T>(
		loader: (args: { request: Request; params: { projectId: string }; context: AppLoadContext }) => Promise<T>,
		path: string,
		projectId: string,
		who: Who,
		context: AppLoadContext,
	): Promise<T | Response> {
		const headers = who === null ? undefined : { Cookie: people[who].cookie }
		try {
			return await loader({ request: new Request(`http://localhost${path}`, { headers }), params: { projectId }, context })
		} catch (thrown) {
			if (thrown instanceof Response && thrown.status < 500) return thrown
			throw thrown
		}
	}
}

/** Whether a route's answer or a tool's says it was done. */
function wentThrough(answer: unknown): boolean {
	if (answer instanceof Response) return answer.status < 400
	if (typeof answer !== 'object' || answer === null) return true
	if ('error' in answer) return false
	const init = 'init' in answer ? answer.init : null
	return !(typeof init === 'object' && init !== null && 'status' in init && typeof init.status === 'number' && init.status >= 400)
}
