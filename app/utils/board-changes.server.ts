import type { PrismaClient } from '@prisma/client'
import type { BoardChanges } from '~/components/tracker/types'
import type { BoardAccess } from './board-access'
import { boardTotals, cardMaker, counted, linkedFields, type BoardProject } from './board-data.server'
import { descriptionOf } from './board-story'
import { storiesWaitingFor, storyBlockers } from './blockers.server'
import { readChunks } from './id-chunks'
import { iterationNumberAt, iterationStartDate } from './iterations'
import { projectCalendar } from './project-settings'
import { namesStory, type StoryParam } from './story-link'
import { isCurrentColumnState } from './story-position'
import { createTrackerDb, toListStories } from './tracker-db.server'

/** These stories and those waiting for them, as this person's board would have them now. The caller has checked the person's access. */
export async function loadBoardChanges(
	prisma: PrismaClient,
	{ projectId, project, access }: { projectId: string; project: BoardProject; access: BoardAccess },
	ids: readonly string[],
	/** The story the board has open */
	link: StoryParam | null,
): Promise<BoardChanges> {
	const trackerDb = createTrackerDb(prisma, projectId)
	const labelsRead = trackerDb.getAllLabels()
	// By id alone: with the project in the query too, SQLite reads every story in it
	const readHere = async (storyIds: readonly string[]) => {
		const rows = await readChunks(storyIds, chunk => prisma.story.findMany({ where: { id: { in: chunk } } }))
		return rows.filter(row => row.projectId === projectId)
	}
	const [asked, waitingIds, labels] = await Promise.all([readHere(ids), storiesWaitingFor(prisma, projectId, ids), labelsRead])
	const alsoChanged = waitingIds.filter(id => !ids.includes(id))
	const hasAccepted = asked.some(row => row.state === 'accepted')
	const [waiting, blockers, acceptedRows] = await Promise.all([
		readHere(alsoChanged),
		storyBlockers(prisma, [...asked.map(row => row.id), ...alsoChanged]),
		hasAccepted ? trackerDb.getAcceptedPoints() : null,
	])
	const stories = await toListStories(prisma, [...asked, ...waiting], labelsRead)
	const shown = await cardMaker(prisma, { projectId, project, access }, stories, blockers)

	const now = new Date()
	const calendar = projectCalendar(project)
	const currentIterationStart = iterationStartDate(calendar, iterationNumberAt(calendar, now))
	const current = stories.filter(s => isCurrentColumnState(s.state))
	const icebox = stories.filter(s => s.state === 'unscheduled')
	const accepted = stories.filter(s => s.state === 'accepted' && (s.acceptedAt ?? s.updatedAt) >= currentIterationStart)
	const unlisted = stories.filter(s => ![current, icebox, accepted].some(list => list.includes(s)))

	const linked = link ? stories.find(namesStory(link)) : undefined
	return {
		currentStories: shown(current),
		iceboxStories: shown(icebox),
		acceptedStories: shown(accepted),
		unlisted: unlisted.map(s => s.id),
		gone: ids.filter(id => !asked.some(row => row.id === id)),
		descriptions: stories.filter(s => ids.includes(s.id)).map(descriptionOf),
		labels,
		totals: acceptedRows && boardTotals(project, counted(acceptedRows, project), calendar, now),
		linked: linked ? linkedFields(linked, unlisted.includes(linked) ? shown([linked])[0] : null) : null,
	}
}
