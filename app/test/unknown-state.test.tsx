import { renderToStaticMarkup } from 'react-dom/server'
import { MemoryRouter } from 'react-router'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { z } from 'zod'
import { BlockedPanel } from '~/components/tracker/Blocked'
import { SearchResults } from '~/components/tracker/BoardSearch'
import { listStories } from '~/mcp/tools/listStories'
import { moveStory } from '~/mcp/tools/moveStory'
import { loader } from '~/routes/tracker.$projectId'
import { EXPORT_PROJECT_SELECT, projectExportPieces } from '~/utils/project-export/export.server'
import { readProjectExport } from '~/utils/project-export/format'
import type { StoryState } from '~/utils/tracker-db.server'
import { sessionCookie, testContext } from './context'
import { createTestDb } from './d1'
import { mcpContext, okOf, runTool } from './mcp'

// A state a newer version saved, as this one meets it after a rollback or in a tab left open over a deploy
const later = z.custom<StoryState>(value => typeof value === 'string').parse('parked')

let test: Awaited<ReturnType<typeof createTestDb>>
let user: { id: string; email: string }
let projectId: string
let otherId: string

beforeAll(async () => {
	test = await createTestDb()
	user = await test.prisma.user.create({ data: { email: 'me@example.com', password: 'x' } })
	const newProject = async (name: string) =>
		(
			await test.prisma.project.create({
				data: { name, userId: user.id, members: { create: [{ userId: user.id, role: 'owner' }] } },
			})
		).id
	projectId = await newProject('Now')
	otherId = await newProject('Other')
	await test.prisma.story.createMany({
		data: [
			{ id: 'parked', projectId, number: 1, title: 'From later', description: '', type: 'feature', state: later, position: 1 },
			{ id: 'waits', projectId, number: 2, title: 'Waits', description: '', type: 'feature', state: 'unstarted', position: 2 },
		],
	})
	await test.prisma.storyBlocker.create({ data: { projectId, storyId: 'waits', blockerId: 'parked' } })
})
afterAll(async () => {
	await test.prisma.$disconnect()
	await test.dispose()
})

describe('a story in a state this version does not know', () => {
	it('leaves the board loading, by its link too', async () => {
		const context = testContext(test.db)
		const request = new Request(`http://localhost/tracker/${projectId}?story=1`, {
			headers: { Cookie: await sessionCookie(context, user) },
		})
		const { data } = await loader({ params: { projectId }, request, context })
		expect(data.currentStories.map(s => s.id)).toEqual(['waits'])
		expect(data.iceboxStories).toEqual([])
	})

	it('draws as a search result and as a blocker', () => {
		const row = { id: 'parked', number: 1, title: 'From later', state: later }
		const answer = { query: '#1', rows: [row], total: 1, named: ['parked'], acceptedToo: 0, closedToo: 0, near: null }
		const nothing = () => undefined
		const results = renderToStaticMarkup(
			<SearchResults
				search={{
					text: '#1',
					type: nothing,
					submit: nothing,
					lookNow: nothing,
					run: nothing,
					showAll: nothing,
					isSearching: true,
					clear: nothing,
					query: '#1',
					answer,
					previous: null,
					opened: { current: null },
				}}
				query='#1'
				loaded={new Map()}
				currentNumbers={new Set()}
				onOpen={nothing}
				onIncludeDone={nothing}
				onOnlyClosed={nothing}
				onHelp={nothing}
			/>,
		)
		expect(results).toContain('parked')
		const panel = renderToStaticMarkup(
			<MemoryRouter>
				<BlockedPanel note={null} blockers={[row]} />
			</MemoryRouter>,
		)
		expect(panel).toContain('Parked')
	})

	it('exports, lists and moves', async () => {
		const project = await test.prisma.project.findUniqueOrThrow({ where: { id: projectId }, select: EXPORT_PROJECT_SELECT })
		let text = ''
		for await (const piece of projectExportPieces(test.prisma, project)) text += piece
		expect(readProjectExport(JSON.parse(text)).stories.map(s => s.state)).toEqual(['unscheduled', 'unstarted'])

		const me = await mcpContext(test.prisma, user)
		expect(okOf(await runTool(listStories, { projectId }, me)).totalCount).toBe(2)
		const moved = okOf(await runTool(moveStory, { projectId, storyId: 'parked', toProjectId: otherId }, me))
		expect(moved.state).toBe('unscheduled')
	})
})
