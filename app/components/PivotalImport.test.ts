import { afterEach, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import fixture from '../../e2e/fixtures/acme_web_20250320_0915.csv?raw'
import { importResultKey } from '~/components/ImportResultBanner'
import { buildImportPlan } from '~/utils/pivotal-import/mapping'
import { parsePivotalCsv } from '~/utils/pivotal-import/pivotal'
import type { ProjectExport } from '~/utils/project-export/format'
import { runExportImport, runPivotalImport } from './PivotalImport'

const Body = z.looseObject({ type: z.string() })

// Answers the import endpoint like the server, except that `failing` request types fail
function stubImportServer(failing: string[]) {
	const sent: string[] = []
	const bodies: unknown[] = []
	const stored = new Map<string, string>()
	vi.stubGlobal('window', { location: { origin: 'https://t.example' } })
	vi.stubGlobal('sessionStorage', { setItem: (key: string, value: string) => stored.set(key, value) })
	vi.stubGlobal('fetch', async (_url: string, init: { body: FormData }) => {
		const body = Body.parse(JSON.parse(String(init.body.get('json'))))
		const { type } = body
		sent.push(type)
		bodies.push(body)
		if (failing.includes(type)) return Response.json({ error: 'Nope' }, { status: 500 })
		if (type === 'start' || type === 'startExport') return Response.json({ projectId: 'p1', importToken: 't' })
		return Response.json({ ok: true })
	})
	return { sent, bodies, stored }
}

afterEach(() => {
	vi.unstubAllGlobals()
})

describe('runPivotalImport', () => {
	const plan = buildImportPlan(parsePivotalCsv(fixture))

	const options = { rewriteLinks: true }

	it('reserves the numbers its stories carry, then sends epics, stories and what waits for what', async () => {
		const { sent, bodies, stored } = stubImportServer([])
		expect(await runPivotalImport('Acme', plan, options, () => undefined)).toBe('p1')
		expect(sent).toEqual(['start', 'epics', 'stories', 'blockers'])
		const blockers = plan.stories.flatMap(s => s.blockedBy.map(blockedBy => ({ story: s.number, blockedBy })))
		expect(blockers).toHaveLength(1)
		expect(bodies[3]).toMatchObject({ projectId: 'p1', importToken: 't', blockers })
		expect(bodies[0]).toMatchObject({ nextStoryNumber: 17 })
		expect(bodies[1]).toMatchObject({ epics: [{ label: 'billing v2' }] })
		expect(stored.get(importResultKey('p1'))).toMatch(/^Imported 16 stories/)
	})

	it('points Pivotal links at the new board, or leaves them when asked to', async () => {
		const link = 'https://www.pivotaltracker.com/story/show/187000109'
		const csv = `Id,Title,Type,Current State,Description\n187000108,One,feature,unstarted,See ${link}\n187000109,Two,feature,accepted,`
		const linked = buildImportPlan(parsePivotalCsv(csv))
		const sentWith = async (rewriteLinks: boolean) => {
			const { bodies } = stubImportServer([])
			await runPivotalImport('Acme', linked, { rewriteLinks }, () => undefined)
			return JSON.stringify(bodies.at(-1))
		}
		expect(await sentWith(true)).toContain('See https://t.example/tracker/p1?story=2')
		expect(await sentWith(false)).toContain(`See ${link}`)
	})

	it.each(['epics', 'stories', 'blockers'])('deletes the half-made project when sending %s fails', async type => {
		const { sent } = stubImportServer([type])
		await expect(runPivotalImport('Acme', plan, options, () => undefined)).rejects.toThrow('Nope')
		expect(sent.slice(-2)).toEqual([type, 'abort'])
	})
})

describe('runExportImport', () => {
	const at = '2026-12-18T00:00:00.000Z'
	const data: ProjectExport = {
		format: 'opentracker-export',
		version: 1,
		exportedAt: at,
		project: {
			id: 'p0',
			name: 'Acme',
			velocity: 10,
			velocityOverride: null,
			iterationLength: 7,
			iterationSchedule: null,
			pointScale: 'fibonacci',
			estimateBugsAndChores: true,
			velocityWindow: 2,
			nextStoryNumber: 2,
			isPublic: false,
			privateRepos: ['https://github.com/acme/secret'],
			createdAt: at,
		},
		labels: [{ id: 'l1', name: 'ux', color: '#60a5fa' }],
		epics: [{ id: 'e1', label: 'ux', description: null, createdAt: at }],
		stories: [
			{
				id: 's1',
				number: 1,
				pivotalId: null,
				type: 'feature',
				title: 'One',
				description: '',
				state: 'unstarted',
				points: null,
				priority: false,
				iteration: 1,
				position: 0,
				labels: ['ux'],
				deadline: null,
				blockedReason: null,
				blockedBy: [],
				proofUrl: null,
				requester: null,
				owners: [],
				startedBy: null,
				createdAt: at,
				updatedAt: at,
				acceptedAt: null,
				finishedAt: null,
				startedAt: null,
				comments: [{ id: 'c1', author: null, githubLogin: null, body: 'Hi', createdAt: at }],
				history: [],
			},
		],
	}

	it('sends the stories in chunks and leaves a result line', async () => {
		const { sent, bodies, stored } = stubImportServer([])
		expect(await runExportImport('Acme', data, () => undefined)).toBe('p1')
		expect(sent).toEqual(['startExport', 'exportStories'])
		expect(bodies[0]).toMatchObject({
			project: {
				iterationSchedule: null,
				pointScale: 'fibonacci',
				estimateBugsAndChores: true,
				velocityWindow: 2,
				privateRepos: ['https://github.com/acme/secret'],
			},
			epics: [{ label: 'ux', description: null, createdAt: at }],
		})
		expect(stored.get(importResultKey('p1'))).toBe('Imported 1 story, 1 epic, 1 label, 1 comment.')
	})

	it('says how many deadlines it left out because they are no real date', async () => {
		const { stored } = stubImportServer([])
		const [first] = data.stories
		const release = { ...first, type: 'release' as const, comments: [] }
		const stories = [first, { ...release, number: 2, deadline: '2026-02-31' }, { ...release, number: 3, deadline: '2027-01-10' }]
		await runExportImport('Acme', { ...data, stories }, () => undefined)
		expect(stored.get(importResultKey('p1'))).toBe(
			'Imported 3 stories, 1 epic, 1 label, 1 comment. 1 deadline left out, not a real date.',
		)
	})

	it('deletes the half-made project when a chunk fails', async () => {
		const { sent } = stubImportServer(['exportStories'])
		await expect(runExportImport('Acme', data, () => undefined)).rejects.toThrow('Nope')
		expect(sent).toEqual(['startExport', 'exportStories', 'abort'])
	})
})
