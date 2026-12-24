import type { PrismaClient } from '@prisma/client'
import type { AppLoadContext } from 'react-router'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { action, ACTION_INTENTS, loader } from '~/routes/tracker.$projectId'
import { loader as commentsLoader } from '~/routes/tracker.$projectId_.comments'
import { loader as exportLoader } from '~/routes/tracker.$projectId_.export[.]csv'
import { loader as historyLoader } from '~/routes/tracker.$projectId_.history'
import { jsonToFormData } from '~/utils/deserialise'
import { ownerMembership } from '~/utils/members.server'
import { createTestDb } from './d1'
import { sessionCookie, testContext } from './context'

let prisma: PrismaClient
let dispose: () => Promise<void>
let context: AppLoadContext
let ownerCookie: string
let strangerCookie: string
const ids = { publicProject: '', privateProject: '', story: '', label: '' }

beforeAll(async () => {
	const db = await createTestDb()
	prisma = db.prisma
	dispose = db.dispose
	context = testContext(db.db)
	const [owner, stranger] = await Promise.all([
		prisma.user.create({ data: { email: 'owner@example.com', password: 'x' } }),
		prisma.user.create({ data: { email: 'stranger@example.com', password: 'x' } }),
	])
	const [publicProject, privateProject] = await Promise.all([
		prisma.project.create({ data: { name: 'Open board', userId: owner.id, isPublic: true, members: ownerMembership(owner.id) } }),
		prisma.project.create({ data: { name: 'Secret board', userId: owner.id, members: ownerMembership(owner.id) } }),
	])
	const label = await prisma.label.create({ data: { projectId: publicProject.id, name: 'ux' } })
	const story = await prisma.story.create({
		data: {
			projectId: publicProject.id,
			number: 1,
			title: 'Original title',
			type: 'feature',
			state: 'unstarted',
			iteration: 1,
			labels: { create: [{ label: { connect: { id: label.id } } }] },
			comments: { create: [{ content: 'First comment' }] },
		},
	})
	Object.assign(ids, { publicProject: publicProject.id, privateProject: privateProject.id, story: story.id, label: label.id })
	;[ownerCookie, strangerCookie] = await Promise.all([sessionCookie(context, owner), sessionCookie(context, stranger)])
})

afterAll(async () => {
	await prisma.$disconnect()
	await dispose()
})

function request(projectId: string, cookie: string | null, body?: Record<string, unknown>): Request {
	const headers = new Headers()
	if (cookie) headers.set('Cookie', cookie)
	const url = `http://localhost/tracker/${projectId}`
	return body ? new Request(url, { method: 'POST', headers, body: jsonToFormData(body) }) : new Request(url, { headers })
}

// The board data, or the Response the loader threw (redirect or 404)
async function load(projectId: string, cookie: string | null) {
	try {
		return await loader({ request: request(projectId, cookie), params: { projectId }, context })
	} catch (thrown) {
		if (thrown instanceof Response) return thrown
		throw thrown
	}
}

async function board(projectId: string, cookie: string | null) {
	const result = await load(projectId, cookie)
	if (result instanceof Response) throw new Error(`expected board data, got ${result.status}`)
	return result.data
}

async function refused(projectId: string, cookie: string | null): Promise<Response> {
	const result = await load(projectId, cookie)
	if (!(result instanceof Response)) throw new Error('expected the loader to refuse')
	return result
}

async function act(projectId: string, cookie: string | null, body: Record<string, unknown>) {
	const result = await action({ request: request(projectId, cookie, body), params: { projectId }, context })
	return { status: result.init?.status ?? 200, data: result.data }
}

function historyRequest(projectId: string, storyId: string, cookie: string | null) {
	const headers = new Headers()
	if (cookie) headers.set('Cookie', cookie)
	const req = new Request(`http://localhost/tracker/${projectId}/history?story=${storyId}`, { headers })
	return historyLoader({ request: req, params: { projectId }, context })
}

async function history(projectId: string, storyId: string, cookie: string | null) {
	return (await historyRequest(projectId, storyId, cookie)).data
}

async function historyStatus(projectId: string, storyId: string, cookie: string | null): Promise<number> {
	try {
		await historyRequest(projectId, storyId, cookie)
		return 200
	} catch (thrown) {
		if (thrown instanceof Response) return thrown.status
		throw thrown
	}
}

async function comments(projectId: string, storyId: string, cookie: string | null) {
	const req = new Request(`http://localhost/tracker/${projectId}/comments?story=${storyId}`, {
		headers: cookie ? { Cookie: cookie } : {},
	})
	try {
		return (await commentsLoader({ request: req, params: { projectId }, context })).data.comments
	} catch (thrown) {
		if (thrown instanceof Response) return thrown.status
		throw thrown
	}
}

// One valid payload per board intent; a new intent without one fails the coverage test below
function payloads(): Record<string, Record<string, unknown>> {
	const storyId = ids.story
	return {
		transition: { type: 'transition', storyId, action: 'start' },
		togglePriority: { type: 'togglePriority', storyId },
		create: { type: 'create', title: 'Injected', storyType: 'feature' },
		delete: { type: 'delete', storyId },
		update: { type: 'update', storyId, title: 'Hacked' },
		toggleTask: { type: 'toggleTask', storyId, line: 0, text: 'Ship it', done: true },
		addLabel: { type: 'addLabel', storyId, labelId: ids.label },
		removeLabel: { type: 'removeLabel', storyId, labelId: ids.label },
		createLabel: { type: 'createLabel', storyId, name: 'injected' },
		reorder: { type: 'reorder', storyId, order: 5, column: 'icebox' },
		setVelocity: { type: 'setVelocity', velocity: 3 },
		addComment: { type: 'addComment', storyId, content: 'Spam' },
		close: { type: 'close', storyId, content: 'Spam' },
		reopen: { type: 'reopen', storyId },
		undo: { type: 'undo', storyId, moveId: 'any-move' },
		setPublic: { type: 'setPublic', isPublic: false },
		setBlocked: { type: 'setBlocked', storyId, reason: 'Vandalised' },
		addBlocker: { type: 'addBlocker', storyId, blocker: '1' },
		removeBlocker: { type: 'removeBlocker', storyId, blockerId: 'any-story' },
		revert: { type: 'revert', eventId: 'any-event' },
		addOwner: { type: 'addOwner', storyId, userId: 'anyone' },
		removeOwner: { type: 'removeOwner', storyId, userId: 'anyone' },
		setRequester: { type: 'setRequester', storyId, userId: 'anyone' },
		createEpic: { type: 'createEpic', name: 'injected' },
		updateEpic: { type: 'updateEpic', epicId: 'any-epic', name: 'Hacked' },
		deleteEpic: { type: 'deleteEpic', epicId: 'any-epic' },
	}
}

describe('public board loader', () => {
	it('shows a public board read-only to a signed-out visitor', async () => {
		const data = await board(ids.publicProject, null)
		expect(data.readOnly).toBe(true)
		expect(data.signedIn).toBe(false)
		expect(data.project.isPublic).toBe(true)
		expect(data.project.url).toBe(`http://localhost/tracker/${ids.publicProject}`)
		expect(data.currentStories.map(s => s.title)).toEqual(['Original title'])
	})

	it('shows a public board read-only to a signed-in stranger and editable to the owner', async () => {
		expect((await board(ids.publicProject, strangerCookie)).readOnly).toBe(true)
		expect((await board(ids.publicProject, ownerCookie)).readOnly).toBe(false)
		expect((await board(ids.privateProject, ownerCookie)).readOnly).toBe(false)
	})

	it('sends a signed-out visitor of a private board to log in, and a stranger gets 404', async () => {
		const anon = await refused(ids.privateProject, null)
		expect(anon.status).toBe(302)
		expect(anon.headers.get('Location')).toContain('/login')
		expect((await refused(ids.privateProject, strangerCookie)).status).toBe(404)
		expect((await refused('no-such-project', strangerCookie)).status).toBe(404)
		expect((await refused('no-such-project', null)).status).toBe(302)
	})
})

describe('public board action', () => {
	it('has a payload for every board intent', () => {
		expect(Object.keys(payloads()).sort()).toEqual([...ACTION_INTENTS].sort())
	})

	for (const [who, cookie] of [
		['signed-out visitor', () => null],
		['signed-in stranger', () => strangerCookie],
	] as const) {
		it(`rejects every write from a ${who} on a public board`, async () => {
			for (const [intent, body] of Object.entries(payloads())) {
				expect((await act(ids.publicProject, cookie(), body)).status, intent).toBe(403)
			}
		})

		it(`gives a ${who} 404 for every intent on a private board`, async () => {
			for (const [intent, body] of Object.entries(payloads())) {
				expect((await act(ids.privateProject, cookie(), body)).status, intent).toBe(404)
			}
		})
	}

	it('left the public board untouched', async () => {
		const [project, story, stories] = await Promise.all([
			prisma.project.findUniqueOrThrow({ where: { id: ids.publicProject } }),
			prisma.story.findUniqueOrThrow({ where: { id: ids.story }, include: { labels: true, comments: true } }),
			prisma.story.count({ where: { projectId: ids.publicProject } }),
		])
		expect(project.isPublic).toBe(true)
		expect(project.velocityOverride).toBeNull()
		expect(stories).toBe(1)
		expect(story).toMatchObject({ title: 'Original title', state: 'unstarted', priority: false })
		expect(story.labels).toHaveLength(1)
		expect(story.comments.map(c => c.content)).toEqual(['First comment'])
	})

	it('lets a visitor read comments on a public board, and nobody else’s', async () => {
		expect(await comments(ids.publicProject, ids.story, null)).toMatchObject([{ content: 'First comment' }])
		for (const cookie of [null, strangerCookie]) expect(await comments(ids.privateProject, ids.story, cookie)).toBe(404)
		// A story asked for through another project shows nothing
		expect(await comments(ids.privateProject, ids.story, ownerCookie)).toEqual([])
	})

	it('lets only the owner download the CSV export', async () => {
		const exportCsv = async (cookie: string | null) => {
			const projectId = ids.publicProject
			const req = new Request(`http://localhost/tracker/${projectId}/export.csv`, {
				headers: cookie ? { Cookie: cookie } : {},
			})
			try {
				return await exportLoader({ request: req, params: { projectId }, context })
			} catch (thrown) {
				if (thrown instanceof Response) return thrown
				throw thrown
			}
		}
		const owner = await exportCsv(ownerCookie)
		expect(owner.status).toBe(200)
		expect(owner.headers.get('Content-Disposition')).toMatch(/^attachment; filename="Open_board_\d{8}_\d{4}\.csv"$/)
		expect(await owner.text()).toContain('Original title')
		expect((await exportCsv(strangerCookie)).status).toBe(404)
		expect((await exportCsv(null)).status).toBe(302)
	})

	it('lets the owner tick a task on the saved description, and 404s writes to a missing story', async () => {
		const projectId = ids.privateProject
		const { id: storyId } = await prisma.story.create({
			data: { projectId, number: 1, title: 'Tasks', type: 'feature', description: '- [ ] Ship it\n- [ ] Tell people' },
		})
		const tick = (line: number, text: string, done: boolean) =>
			act(projectId, ownerCookie, { type: 'toggleTask', storyId, line, text, done })
		expect(await tick(1, 'Tell people', true)).toEqual({
			status: 200,
			data: { success: true, description: '- [ ] Ship it\n- [x] Tell people' },
		})
		expect((await tick(1, 'Ship it', false)).status).toBe(409)
		expect(
			(await act(projectId, ownerCookie, { type: 'toggleTask', storyId: 'gone', line: 0, text: 'Ship it', done: true })).status,
		).toBe(404)
		expect((await act(projectId, ownerCookie, { type: 'update', storyId: 'gone', title: 'Lost' })).status).toBe(404)
		expect((await prisma.story.findUniqueOrThrow({ where: { id: storyId } })).description).toBe(
			'- [ ] Ship it\n- [x] Tell people',
		)
	})

	it('refuses a title or description edit over someone else’s change, but not over a task tick or its own save', async () => {
		const projectId = ids.privateProject
		const { id: storyId } = await prisma.story.create({
			data: { projectId, number: 40, title: 'Theirs', type: 'feature', description: '- [x] Ship it' },
		})
		const edit = async (fields: Record<string, unknown>) =>
			(await act(projectId, ownerCookie, { type: 'update', storyId, ...fields })).status
		const saved = () => prisma.story.findUniqueOrThrow({ where: { id: storyId }, select: { title: true, description: true } })

		expect(await edit({ title: 'Mine', baseTitle: 'Old', sent: [] })).toBe(409)
		expect(await edit({ description: 'Mine', baseDescription: 'Old', sent: [] })).toBe(409)
		expect(await saved()).toEqual({ title: 'Theirs', description: '- [x] Ship it' })

		expect(await edit({ title: 'Mine', baseTitle: 'Old', sent: ['Theirs'] })).toBe(200)
		expect(await edit({ description: '- [ ] Ship it\nNotes', baseDescription: '- [ ] Ship it', sent: [] })).toBe(200)
		expect(await saved()).toEqual({ title: 'Mine', description: '- [x] Ship it\nNotes' })
	})

	it.each([
		{ field: 'title', base: 'baseTitle', number: 41 },
		{ field: 'description', base: 'baseDescription', number: 42 },
	] as const)(
		'lets one of two $field edits saved at the same moment win, and refuses the other',
		async ({ field, base, number }) => {
			const projectId = ids.privateProject
			const { id: storyId } = await prisma.story.create({
				data: { projectId, number, title: 'Agreed', type: 'feature', description: 'Agreed' },
			})
			const texts = ['Mine', 'Theirs']
			const results = await Promise.all(
				texts.map(text => act(projectId, ownerCookie, { type: 'update', storyId, [field]: text, [base]: 'Agreed', sent: [] })),
			)
			expect(results.map(r => r.status).sort()).toEqual([200, 409])
			const winner = texts[results.findIndex(r => r.status === 200)]
			expect((await prisma.story.findUniqueOrThrow({ where: { id: storyId } }))[field]).toBe(winner)
			const events = await prisma.storyEvent.findMany({ where: { storyId, field }, select: { oldValue: true, newValue: true } })
			expect(events).toEqual([{ oldValue: 'Agreed', newValue: winner }])
		},
	)

	it('saves neither text when one of the two is refused', async () => {
		const projectId = ids.privateProject
		const { id: storyId } = await prisma.story.create({
			data: { projectId, number: 43, title: 'Agreed', type: 'feature', description: 'Theirs' },
		})
		const edit = { title: 'Mine', baseTitle: 'Agreed', description: 'Mine', baseDescription: 'Old', sent: [] }
		expect((await act(projectId, ownerCookie, { type: 'update', storyId, ...edit })).status).toBe(409)
		expect(await prisma.story.findUniqueOrThrow({ where: { id: storyId } })).toMatchObject({
			title: 'Agreed',
			description: 'Theirs',
		})
	})

	it('records board edits as the owner, and reverts one from history', async () => {
		const projectId = ids.privateProject
		const { id: storyId } = await prisma.story.create({
			data: { projectId, number: 2, title: 'Estimate', type: 'feature', state: 'unstarted', iteration: 1, points: 2 },
		})
		expect((await act(projectId, ownerCookie, { type: 'update', storyId, points: '4' })).status).toBe(200)
		const before = await history(projectId, storyId, ownerCookie)
		expect(before.entries[0]).toMatchObject({ field: 'points', oldValue: '2', newValue: '4', actor: 'You', revertible: true })

		expect((await act(projectId, ownerCookie, { type: 'revert', eventId: before.entries[0].id })).status).toBe(200)
		expect((await prisma.story.findUniqueOrThrow({ where: { id: storyId } })).points).toBe(2)
		const after = await history(projectId, storyId, ownerCookie)
		expect(after.entries.map(e => [e.oldValue, e.newValue, e.revertible])).toEqual([
			['4', '2', true],
			['2', '4', false],
		])
		expect((await act(projectId, ownerCookie, { type: 'revert', eventId: 'missing' })).status).toBe(404)
	})

	it('clears the deadline when a release stops being one, by an edit or a revert', async () => {
		const projectId = ids.privateProject
		const { id: storyId } = await prisma.story.create({
			data: { projectId, number: 3, title: 'Launch', type: 'feature', state: 'unstarted', iteration: 1 },
		})
		const saved = () => prisma.story.findUniqueOrThrow({ where: { id: storyId } })
		await act(projectId, ownerCookie, { type: 'update', storyId, storyType: 'release' })
		await act(projectId, ownerCookie, { type: 'update', storyId, deadline: '2027-02-01' })
		expect(await saved()).toMatchObject({ type: 'release', deadline: '2027-02-01' })

		const typeChange = (await history(projectId, storyId, ownerCookie)).entries.find(e => e.field === 'type')
		expect((await act(projectId, ownerCookie, { type: 'revert', eventId: typeChange?.id ?? '' })).status).toBe(200)
		expect(await saved()).toMatchObject({ type: 'feature', deadline: null })

		await act(projectId, ownerCookie, { type: 'update', storyId, storyType: 'release' })
		await act(projectId, ownerCookie, { type: 'update', storyId, deadline: '2027-03-01' })
		await act(projectId, ownerCookie, { type: 'update', storyId, storyType: 'chore' })
		expect(await saved()).toMatchObject({ type: 'chore', deadline: null })
	})

	it('shows a public story history to visitors without emails or revert, and hides a private one', async () => {
		await prisma.storyEvent.create({
			data: {
				storyId: ids.story,
				projectId: ids.publicProject,
				actorUserId: (await prisma.user.findFirstOrThrow({ where: { email: 'owner@example.com' } })).id,
				actorLabel: 'owner@example.com',
				field: 'title',
				oldValue: 'Draft',
				newValue: 'Original title',
			},
		})
		const visitor = await history(ids.publicProject, ids.story, null)
		expect(visitor.entries[0]).toMatchObject({ actor: 'Owner', revertible: false })
		expect(JSON.stringify(visitor)).not.toContain('@')
		// The old title may predate the board going public: visitors see that it changed, not what it said
		expect(visitor.entries[0]).toMatchObject({ field: 'title', oldValue: null, newValue: null, valuesHidden: true })
		expect(JSON.stringify(visitor)).not.toContain('Draft')
		const owner = await history(ids.publicProject, ids.story, ownerCookie)
		expect(owner.entries[0]).toMatchObject({ oldValue: 'Draft', newValue: 'Original title', valuesHidden: false })
		expect(await historyStatus(ids.privateProject, ids.story, strangerCookie)).toBe(404)
		expect(await historyStatus(ids.privateProject, ids.story, ownerCookie)).toBe(404)
	})

	it('lets the owner make the board private and public again', async () => {
		expect((await act(ids.publicProject, ownerCookie, { type: 'setPublic', isPublic: false })).status).toBe(200)
		expect((await prisma.project.findUniqueOrThrow({ where: { id: ids.publicProject } })).isPublic).toBe(false)
		expect((await refused(ids.publicProject, strangerCookie)).status).toBe(404)
		expect((await act(ids.publicProject, ownerCookie, { type: 'setPublic', isPublic: true })).status).toBe(200)
		expect((await prisma.project.findUniqueOrThrow({ where: { id: ids.publicProject } })).isPublic).toBe(true)
	})
})
