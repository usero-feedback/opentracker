import { startTransition, useState, useEffect, useLayoutEffect, useRef, useMemo, useCallback } from 'react'
import { flushSync } from 'react-dom'
import type {
	ActionFunctionArgs,
	ClientActionFunctionArgs,
	ClientLoaderFunctionArgs,
	LoaderFunctionArgs,
	MetaFunction,
	ShouldRevalidateFunctionArgs,
} from 'react-router'
import { data, Link, redirect, useFetcher, useFetchers, useLoaderData, useNavigation, useParams, useSubmit } from 'react-router'
import { useToast } from '~/hooks/use-toast'
import { ImportResultBanner } from '~/components/ImportResultBanner'
import { isTypingTarget, useKeyboardShortcut } from '~/hooks/use-keyboard-shortcut'
import {
	DndContext,
	DragOverlay,
	type Active,
	type DragCancelEvent,
	type DragEndEvent,
	type DragStartEvent,
	type Over,
	PointerSensor,
	TouchSensor,
	KeyboardSensor,
	useSensor,
	useSensors,
} from '@dnd-kit/core'
import { Menu, Search } from 'lucide-react'
import { z } from 'zod'
import { Button } from '~/components/ui/button'
import { placeAt, placeStory, undoStoryMove } from '~/utils/place-story.server'
import { createTrackerDb, type NewStory, type TextEdits } from '~/utils/tracker-db.server'
import { BLOCKED_REASON_MAX } from '~/utils/blocked'
import { sendClosedApart } from '~/utils/blockers'
import { boardStory, descriptionOf } from '~/utils/board-story'
import { projectBlockers, withBlockers } from '~/utils/blockers.server'
import { deadlineArg } from '~/utils/deadline'
import { normaliseLabelName } from '~/utils/label-colors'
import {
	compareCurrentOrder,
	comparePosition,
	applyDrop,
	DROP_CONTEXT,
	dropLanding,
	dropSpot,
	isCurrentColumnState,
	isSettled,
	sameColumnPlacement,
	type BoardColumn,
	type Drop,
	type DropPlacement,
} from '~/utils/story-position'
import {
	ACTION_TO_STATE,
	applyStoryState,
	closeRefusalText,
	isTransitionAction,
	REOPEN_FIRST,
	stateRefusal,
} from '~/utils/story-state'
import { userActor } from '~/utils/story-events.server'
import { revertStoryEvent } from '~/utils/story-revert.server'
import { listMembers } from '~/utils/members.server'
import { boardPerson, yourself } from '~/utils/owners'
import { resolveMember } from '~/utils/owners.server'
import { groupMyWork, myWorkCount } from '~/utils/my-work'
import { getPrisma } from '~/utils/db.server'
import { openBoard } from '~/utils/open-board.server'
import { asPerson, getLoginRedirectString } from '~/utils/session.server'
import { storiesFor } from '~/utils/agent-presence'
import { canEdit, canRunIntent } from '~/utils/board-access'
import { copyLater } from '~/utils/copy-later'
import { holdSaves, onBoardAnswer, runBoardAction } from '~/utils/board-action'
import { didText, doingText, undoRefusalText, type UndoStep } from '~/utils/undo'
import { deserialise, jsonToFormData, formDataToJson } from '~/utils/deserialise'
import { epicDescriptionArg, epicNameArg, epicRankArg } from '~/utils/epics'
import { createEpic, deleteEpic, listEpics, updateEpic } from '~/utils/epics.server'
import { namesStory, parseStoryParam, parseStoryRef } from '~/utils/story-link'
import { needsBoardLoad, readBoardUrl } from '~/utils/board-url'
import { DONE_LIMIT_MAX, doneWindow, pointsOfIterations } from '~/utils/done-window'
import { amongClosed } from '~/utils/search-query'
import { fillPivotalIdsLater } from '~/utils/pivotal-id.server'
import { visitorView } from '~/github/visitors.server'
import { useBoardUrl } from '~/hooks/use-board-url'
import { useLiveBoard } from '~/hooks/use-live-board'
import { usePreloadedRoute } from '~/hooks/use-preloaded-route'
import { boardCache } from '~/live/board-cache'
import { earlyBoards } from '~/live/early-boards'
import { boardAt } from '~/live/fetch-board'
import { projectChanged, revokeViewersLater } from '~/live/notify.server'
import { proofUrlArg } from '~/utils/proof-url'
import { REJECTION_REASON_MAX, rejectionComment } from '~/utils/rejection'
import { parsePoints } from '~/components/tracker/story-update'
import { sentStory, type NewStoryForm } from '~/components/tracker/new-story'
import {
	StoryCard,
	Sidebar,
	AddStoryDialog,
	DroppableColumn,
	canTransition,
	IterationHeader,
	VelocityControl,
	MobileDrawer,
	VelocityView,
	BoardViewerProvider,
	BoardDataProvider,
	MyWorkView,
	EpicsView,
	ShareDialog,
	ShortcutsDialog,
	usePublicBoard,
} from '~/components/tracker'
import { Wordmark } from '~/components/Wordmark'
import { DoneView } from '~/components/tracker/DoneView'
import { SearchBox, SearchResults, useBoardSearch } from '~/components/tracker/BoardSearch'
import { SearchHelpDialog } from '~/components/tracker/SearchHelp'
import { HoldTyping } from '~/components/tracker/HoldTyping'
import { useBoardDescriptions, wantedOf } from '~/components/tracker/use-description'
import { MissingStory } from '~/components/tracker/MissingStory'
import { ProjectsOpening } from '~/components/tracker/ProjectsFrame'
import { ShowMore } from '~/components/tracker/ShowMore'
import { useCloseAnswers } from '~/components/tracker/use-close-answers'
import { useUndo } from '~/components/tracker/use-undo'
import { StoryLine, UNDO_MESSAGE_MS, UndoButton, ViewButton } from '~/components/tracker/UndoMessage'
import { LIST_WINDOW, windowIterations, windowList } from '~/utils/list-window'
import { AddStoryRow } from '~/components/tracker/AddStoryRow'
import { screenReaderInstructions, storyAnnouncements } from '~/components/tracker/dnd-announcements'
import { boardKeyboardCodes, refocusMoved, useKeyboardDrag, useKeyboardDragCancel } from '~/components/tracker/keyboard-drag'
import type { AddStoryDestination, Story, StoryState, TrackerLoaderData } from '~/components/tracker'
import { acceptedThisIteration, epicProjections, planIterations, projectedDates } from '~/utils/iteration-planning'
import { currentLength, iterationNumberAt, iterationStartDate, unclampedIterationAt } from '~/utils/iterations'
import {
	CALENDAR_SELECT,
	countedPoints,
	isEstimable,
	isStoryType,
	pointScaleOf,
	pointsRefusal,
	projectCalendar,
	scaleValues,
} from '~/utils/project-settings'
import { checkPoints, loadEstimateRules } from '~/utils/project-settings.server'
import { boardVelocity, recentAccepts } from '~/utils/velocity.server'

export const meta: MetaFunction<typeof loader> = ({ data }) => {
	const projectName = data?.project?.name ?? 'Project'
	// A project named opentracker would read "opentracker · opentracker"
	const title = projectName.trim().toLowerCase() === 'opentracker' ? 'opentracker' : `${projectName} · opentracker`
	if (!data?.project.isPublic) return [{ title }, { name: 'robots', content: 'noindex' }]
	const description = `${projectName} is built in the open. See what is in progress, what is next and what shipped.`
	const image = 'https://tracker.usero.io/imgs/both-devices-without-background.png'
	return [
		{ title },
		{ name: 'description', content: description },
		{ name: 'robots', content: 'index, follow' },
		{ tagName: 'link', rel: 'canonical', href: data.project.url },
		{ property: 'og:title', content: title },
		{ property: 'og:description', content: description },
		{ property: 'og:type', content: 'website' },
		{ property: 'og:url', content: data.project.url },
		{ property: 'og:image', content: image },
		{ name: 'twitter:card', content: 'summary_large_image' },
		{ name: 'twitter:title', content: title },
		{ name: 'twitter:description', content: description },
		{ name: 'twitter:image', content: image },
	]
}

// Loader
export const loader = async ({ params, request, context }: LoaderFunctionArgs) => {
	const url = new URL(request.url)
	const storyParam = parseStoryParam(url.searchParams.get('story'))

	// Get projectId from URL params
	const projectId = params.projectId
	if (!projectId) {
		throw new Response('Project ID is required', { status: 400 })
	}

	const { prisma, user, project, access } = await openBoard(request, context, projectId, prisma =>
		prisma.project.findUnique({
			where: { id: projectId },
			select: {
				name: true,
				velocity: true,
				velocityOverride: true,
				velocityWindow: true,
				pointScale: true,
				estimateBugsAndChores: true,
				isPublic: true,
				nextStoryNumber: true,
				pivotalIdsFrom: true,
				...CALENDAR_SELECT,
			},
		}),
	)
	if (!project) {
		if (!user) throw redirect(getLoginRedirectString(request))
		throw new Response('Project not found', { status: 404 })
	}

	try {
		const trackerDb = createTrackerDb(prisma, projectId)

		const now = new Date()
		const calendar = projectCalendar(project)
		const currentIteration = iterationNumberAt(calendar, now)
		const currentIterationStart = iterationStartDate(calendar, currentIteration)
		// Bugs and chores show and count no points unless the project estimates them
		const counted = <T extends { type: string; points: number | null }>(stories: T[]): T[] =>
			stories.map(story => ({ ...story, points: countedPoints(story, project) }))
		const openEpicId = url.searchParams.get('epic')
		const wantsDone = url.searchParams.get('view') === 'done'
		const isThisIteration = (story: Pick<Story, 'acceptedAt' | 'updatedAt'>) =>
			(story.acceptedAt ?? story.updatedAt) >= currentIterationStart
		const labelsRead = trackerDb.getAllLabels()
		const doneLimit = readBoardUrl(url.search).doneLimit
		// Done waits for every accept date, to load only its newest iterations. No other view reads them all
		const everyAccept = wantsDone ? trackerDb.getAcceptedPoints() : null
		const windowRead = everyAccept?.then(rows => doneWindow(rows, { calendar, now, limit: doneLimit })) ?? null
		// Each of these starts at once; a read added after them makes everyone wait for one more trip to the database
		const [board, window, blockers, acceptedRows, acceptedCount, recent, labels, members, viewersTeamSize, epics, epicAccepted] =
			await Promise.all([
				windowRead
					? windowRead.then(({ since, newest }) => trackerDb.getBoardStories(since, labelsRead, newest))
					: trackerDb.getBoardStories(currentIterationStart, labelsRead),
				windowRead,
				projectBlockers(prisma, [projectId]),
				everyAccept,
				everyAccept ? null : trackerDb.countAccepted(),
				everyAccept ? null : recentAccepts(prisma, [{ ...project, id: projectId }], now).then(([recent]) => recent),
				labelsRead,
				// The pickers' list: only people who can change owners get it
				canEdit(access) ? listMembers(prisma, projectId) : [],
				access === 'viewer' ? prisma.projectMember.count({ where: { projectId } }) : null,
				listEpics(prisma, projectId, project, labelsRead),
				openEpicId === null ? [] : trackerDb.getAcceptedInEpic(openEpicId),
			])
		// Done has every row, so its velocity and count come from those
		const accepted = counted(acceptedRows ?? [])
		const { computed: computedVelocity, velocity, measured } = recent ?? boardVelocity(project, accepted, calendar, now)
		const { current: currentStories, icebox: iceboxStories } = board
		const doneStories = wantsDone ? board.accepted : null
		const acceptedStories = wantsDone ? board.accepted.filter(isThisIteration) : board.accepted
		const stats = {
			currentCount: currentStories.length,
			iceboxCount: iceboxStories.length,
			doneCount: acceptedCount ?? accepted.length,
		}

		const loaded = [...currentStories, ...iceboxStories, ...(doneStories ?? acceptedStories), ...epicAccepted]
		const listed = storyParam && loaded.find(namesStory(storyParam))
		const unlisted = storyParam && !listed ? await trackerDb.getLinkedStory(storyParam) : undefined
		const linked = listed ?? unlisted
		const missingNumber = storyParam && 'number' in storyParam ? storyParam.number : null

		// A linked story from before the window shows alone, so its iteration needs its points too
		const linkedDone = window && unlisted?.state === 'accepted' ? unlisted : null
		const partial = [
			window?.newest === undefined ? null : window.from,
			linkedDone && unclampedIterationAt(calendar, linkedDone.acceptedAt ?? linkedDone.updatedAt),
		].filter(n => n !== null)

		if (project.pivotalIdsFrom !== null && access !== 'public') fillPivotalIdsLater(context, projectId)

		const listedAndLinked = unlisted ? [...loaded, unlisted] : loaded
		const forVisitor = access === 'public' ? await visitorView(prisma, projectId, listedAndLinked) : null
		const shown = (stories: typeof loaded) => {
			const visible = withBlockers(storiesFor(access, counted(stories)), blockers).map(story =>
				sendClosedApart(boardStory(story)),
			)
			return forVisitor ? visible.map(forVisitor) : visible
		}
		return data<TrackerLoaderData>({
			currentStories: shown(currentStories),
			iceboxStories: shown(iceboxStories),
			acceptedStories: shown(acceptedStories),
			doneStories: doneStories && shown(doneStories),
			doneWindow: window && {
				limit: doneLimit,
				from: window.from,
				hidden: Math.max(0, window.hidden - (linkedDone ? 1 : 0)),
				points: pointsOfIterations(accepted, calendar, partial),
			},
			labels,
			epics,
			epicAccepted: openEpicId === null ? null : { epicId: openEpicId, stories: shown(epicAccepted) },
			stats,
			project: {
				name: project.name,
				velocity,
				velocityOverride: project.velocityOverride,
				computedVelocity,
				measured,
				velocityWindow: project.velocityWindow,
				iterationLength: currentLength(calendar),
				calendar,
				pointValues: scaleValues(pointScaleOf(project.pointScale)),
				estimateBugsAndChores: project.estimateBugsAndChores,
				isPublic: project.isPublic,
				url: `${url.origin}/tracker/${projectId}`,
				// The team's size is the team's business
				memberCount: access === 'public' ? null : (viewersTeamSize ?? members.length),
			},
			velocityData: [],
			linkedNumber: linked?.number ?? null,
			openDescription: linked ? descriptionOf(linked) : null,
			linkedStory: unlisted && unlisted.state !== 'closed' ? (shown([unlisted])[0] ?? null) : null,
			closedStory: unlisted?.state === 'closed' ? (shown([unlisted])[0] ?? null) : null,
			missingStory:
				storyParam && !linked
					? { number: missingNumber, existed: missingNumber === null || missingNumber < project.nextStoryNumber }
					: null,
			people: members.map(boardPerson),
			me: user && access !== 'public' ? yourself(await asPerson(user, context)) : null,
			access,
			readOnly: !canEdit(access),
			signedIn: user !== null,
		})
	} catch (error) {
		throw new Response(error instanceof Error ? error.message : 'Failed to load tracker data', { status: 503 })
	}
}

// A reload that fails keeps the board on screen, and useLiveBoard tries again; only the first load can show the error page
export const clientLoader = ({ params, request, serverLoader }: ClientLoaderFunctionArgs) => {
	const { pathname, search } = new URL(request.url)
	const fetchBoard = async () =>
		(await earlyBoards.take(pathname, board => boardAt(board, search))) ?? serverLoader<typeof loader>()
	return boardCache.load(params.projectId, request.signal, fetchBoard, pathname + search)
}

// Opening and closing stories and most views need nothing new from the server
export const shouldRevalidate = ({
	currentUrl,
	nextUrl,
	nextParams,
	formMethod,
	defaultShouldRevalidate,
}: ShouldRevalidateFunctionArgs) => {
	const moving = formMethod === undefined && currentUrl.pathname === nextUrl.pathname && currentUrl.search !== nextUrl.search
	const board = boardCache.current(nextParams.projectId)
	if (!moving || !board) return defaultShouldRevalidate
	const stories = [...board.currentStories, ...board.iceboxStories, ...board.acceptedStories]
	const accepted = [...(board.doneStories ?? []), ...(board.epicAccepted?.stories ?? [])]
	const closed = board.closedStory ? [board.closedStory] : []
	return needsBoardLoad(currentUrl, nextUrl, param => [...stories, ...accepted, ...closed].some(namesStory(param)))
}

// Saves only. A read sent as an action cancels an earlier save's reload when it lands, so reads get a loader route
const KEPT_AS_DRAFT = 'Someone else changed this. Yours is kept as a draft.'

const ActionSchema = z.discriminatedUnion('type', [
	z.object({
		type: z.literal('transition'),
		storyId: z.string(),
		action: z.enum(['start', 'finish', 'deliver', 'accept', 'reject', 'restart']),
		// Reject only: saved as a "Rejected: " comment
		reason: z.string().max(REJECTION_REASON_MAX).optional(),
	}),
	z.object({
		type: z.literal('togglePriority'),
		storyId: z.string(),
	}),
	z.object({
		type: z.literal('create'),
		id: z.string().optional(), // Client-provided ID
		title: z.string().min(1),
		description: z.string().optional(),
		storyType: z.enum(['feature', 'bug', 'chore', 'release']),
		points: z.string().optional(),
		// Releases only; '' is none
		deadline: z.union([z.literal(''), deadlineArg]).optional(),
		iterationId: z.string().optional(),
	}),
	z.object({
		type: z.literal('delete'),
		storyId: z.string(),
	}),
	z.object({
		type: z.literal('update'),
		storyId: z.string(),
		title: z.string().optional(),
		description: z.string().optional(),
		// The text the edit began from, so it never overwrites someone else's change made since
		baseTitle: z.string().optional(),
		baseDescription: z.string().optional(),
		// The sender's own earlier versions of it, which may or may not have been saved
		sent: z.array(z.string()).optional(),
		storyType: z.enum(['feature', 'bug', 'chore', 'release']).optional(),
		state: z.enum(['unscheduled', 'unstarted', 'started', 'finished', 'delivered', 'accepted', 'rejected']).optional(),
		points: z.string().optional(),
		// Releases only; '' clears either
		deadline: z.union([z.literal(''), deadlineArg]).optional(),
		proofUrl: z.union([z.literal(''), proofUrlArg]).optional(),
	}),
	z.object({
		type: z.literal('toggleTask'),
		storyId: z.string(),
		// Zero-based line in the saved description, and the task's text there, so a shifted line is refused
		line: z.number().int().min(0),
		text: z.string(),
		done: z.boolean(),
	}),
	z.object({
		type: z.literal('addLabel'),
		storyId: z.string(),
		labelId: z.string(),
	}),
	z.object({
		type: z.literal('removeLabel'),
		storyId: z.string(),
		labelId: z.string(),
	}),
	z.object({
		type: z.literal('createLabel'),
		storyId: z.string(),
		name: z.string().transform(normaliseLabelName).pipe(z.string().min(1).max(50)),
	}),
	z.object({
		type: z.literal('reorder'),
		storyId: z.string(),
		column: z.enum(['current', 'icebox']),
		// Where it was dropped: what stood around it, nearest first, and its position there
		from: z.enum(['current', 'icebox']).optional(),
		above: z.array(z.string()).max(DROP_CONTEXT).optional(),
		below: z.array(z.string()).max(DROP_CONTEXT).optional(),
		at: z.number().optional(),
		// A tab opened before drops said that sends the position it worked out instead
		order: z.number().optional(),
	}),
	z.object({
		type: z.literal('setVelocity'),
		// null goes back to the average over the project's velocity window
		velocity: z.number().int().min(1).max(100).nullable(),
	}),
	z.object({
		type: z.literal('addComment'),
		storyId: z.string(),
		content: z.string().min(1),
	}),
	z.object({
		// "We're not doing this", with what is in the comment box, if anything: both are saved or neither
		type: z.literal('close'),
		storyId: z.string(),
		content: z.string().trim().optional(),
	}),
	z.object({
		// Back into the icebox
		type: z.literal('reopen'),
		storyId: z.string(),
	}),
	z.object({
		// Undoes the sender's own change of a story's state or place, by the id its answer gave
		type: z.literal('undo'),
		storyId: z.string(),
		moveId: z.string(),
	}),
	z.object({
		type: z.literal('setPublic'),
		isPublic: z.boolean(),
	}),
	z.object({
		type: z.literal('setBlocked'),
		storyId: z.string(),
		// null unblocks
		reason: z.string().trim().min(1).max(BLOCKED_REASON_MAX).nullable(),
		// The notes this one was typed over, '' for none; any other is someone else's, and is kept
		versions: z.array(z.string()).max(10).optional(),
	}),
	z.object({
		// Makes the story wait for another one in this project
		type: z.literal('addBlocker'),
		storyId: z.string(),
		// Its id, or its number as people write it: 12, #12 or TR-12
		blocker: z.string().trim().min(1).max(100),
	}),
	z.object({
		type: z.literal('removeBlocker'),
		storyId: z.string(),
		blockerId: z.string(),
	}),
	z.object({
		// Sets one history change's field back to its old value, as a new change
		type: z.literal('revert'),
		eventId: z.string(),
	}),
	z.object({
		// One person at a time, so a stale card can't wipe an owner it hasn't seen
		type: z.literal('addOwner'),
		storyId: z.string(),
		userId: z.string(),
	}),
	z.object({
		type: z.literal('removeOwner'),
		storyId: z.string(),
		userId: z.string(),
	}),
	z.object({
		type: z.literal('setRequester'),
		storyId: z.string(),
		userId: z.string(),
	}),
	z.object({
		type: z.literal('createEpic'),
		name: epicNameArg,
	}),
	z.object({
		type: z.literal('updateEpic'),
		epicId: z.string(),
		name: epicNameArg.optional(),
		// '' clears it
		description: epicDescriptionArg.optional(),
		rank: epicRankArg.optional(),
	}),
	z.object({
		type: z.literal('deleteEpic'),
		epicId: z.string(),
	}),
])

function dropRefusal(reason: 'missing' | 'accepted' | 'closed' | 'elsewhere' | 'busy', column: BoardColumn): string {
	switch (reason) {
		case 'missing':
			return 'This story was deleted or moved to another project.'
		case 'accepted':
			return 'This story has been accepted, so it stays in Done.'
		case 'closed':
			return REOPEN_FIRST
		case 'elsewhere':
			return `Someone moved this story to ${column === 'icebox' ? 'Current / Backlog' : 'the Icebox'} meanwhile, so it stays there.`
		case 'busy':
			return 'Others kept moving stories at the same time. Try again.'
	}
}

export const ACTION_INTENTS = ActionSchema.options.map(option => option.shape.type.value)

// Every board save passes through here, so one place shows a failure
export const clientAction = ({ request, serverAction }: ClientActionFunctionArgs) => runBoardAction(request, serverAction)

// Action
export const action = async ({ params, request, context }: ActionFunctionArgs) => {
	// Get projectId from URL params
	const projectId = params.projectId
	if (!projectId) {
		return data({ error: 'Project ID is required' }, { status: 400 })
	}

	// Parse action data first so we know which queries to run
	let actionData: z.infer<typeof ActionSchema>
	try {
		actionData = await deserialise(request, ActionSchema)
	} catch (error) {
		return data({ error: 'Invalid action data' }, { status: 400 })
	}

	// What these check before they write, read beside the access check
	const checkedId = actionData.type === 'transition' || actionData.type === 'addComment' ? actionData.storyId : null
	const [{ prisma, user, access }, storyState] = await Promise.all([
		openBoard(request, context, projectId, prisma =>
			prisma.project.findUnique({ where: { id: projectId }, select: { isPublic: true } }),
		),
		checkedId === null ? undefined : createTrackerDb(getPrisma({ context }), projectId).getStoryState(checkedId),
	])

	// Viewers and the public may only read; owners and members write; sharing is owner-only
	if (!access) {
		return data({ error: 'Project not found' }, { status: 404 })
	}
	// Writes need owner or member below, so a signed-out request never reaches one
	const trackerDb = user ? createTrackerDb(prisma, projectId, { actor: userActor(user) }) : createTrackerDb(prisma, projectId)
	if (!canRunIntent(access, actionData.type)) {
		const error = canEdit(access) ? 'Only a project owner can change this' : 'You can view this project but not change it'
		return data({ error }, { status: 403 })
	}

	// Someone closed or deleted it between the check and the write
	const notLanded = async (storyId: string) =>
		(await trackerDb.getStoryState(storyId))
			? data({ error: REOPEN_FIRST, unsure: halfDone() }, { status: 409 })
			: data({ error: 'Story not found' }, { status: 404 })
	// Refused after a first write of it landed, which the tab's undo has to know
	const halfDone = () => (trackerDb.undoStep() === null ? undefined : true)

	try {
		switch (actionData.type) {
			case 'transition': {
				const { storyId, action } = actionData

				// Validate the transition (storyState was fetched in parallel above)
				if (!storyState) {
					return data({ error: 'Story not found' }, { status: 404 })
				}
				if (storyState.state === 'closed') return data({ error: REOPEN_FIRST }, { status: 409 })
				if (!canTransition(storyState.state, action)) {
					return data({ error: `Invalid transition: cannot ${action} from ${storyState.state}` }, { status: 400 })
				}

				if (!(await applyStoryState(trackerDb, storyId, storyState, ACTION_TO_STATE[action]))) return await notLanded(storyId)
				const comment = action === 'reject' ? rejectionComment(actionData.reason) : null
				if (comment) await trackerDb.addComment(storyId, comment)
				break
			}
			case 'togglePriority': {
				await trackerDb.togglePriority(actionData.storyId)
				break
			}
			case 'create': {
				// Releases don't have points
				const points = actionData.storyType === 'release' ? null : parsePoints(actionData.points)
				const pointsError = await checkPoints(prisma, projectId, points, actionData.storyType)
				if (pointsError) return data({ error: pointsError }, { status: 400 })
				// Any iteration id means Current; the server picks the real iteration number
				const toCurrent = actionData.iterationId !== undefined && actionData.iterationId !== 'null'
				const iterationId = toCurrent ? await trackerDb.currentIteration() : null
				const storyData: NewStory = {
					title: actionData.title,
					description: actionData.description ?? '',
					type: actionData.storyType,
					state: toCurrent ? 'unstarted' : 'unscheduled',
					points,
					labels: [],
					priority: false,
					iteration: iterationId,
					deadline: actionData.storyType === 'release' && actionData.deadline ? actionData.deadline : null,
				}
				if (actionData.id) {
					storyData.id = actionData.id // Pass client-provided ID if present
				}
				await trackerDb.createStory(storyData)
				break
			}
			case 'delete': {
				const { storyId } = actionData
				// Already gone is what was asked for; still there, the board would hide a story that lives on
				if (!(await trackerDb.deleteStory(storyId)) && (await trackerDb.getStoryState(storyId)))
					return data({ error: 'The story was not deleted. Try again.' }, { status: 500 })
				break
			}
			case 'update': {
				// Before anything is written: someone closed it while this card was open
				const from = actionData.state === undefined ? undefined : await trackerDb.getStoryState(actionData.storyId)
				const refusal = from && actionData.state !== undefined ? stateRefusal(from.state, actionData.state) : null
				if (refusal) return data({ error: refusal }, { status: 409 })
				const updates: Parameters<typeof trackerDb.updateStory>[1] = {}
				const { title, baseTitle, description, baseDescription, sent = [] } = actionData
				const edits: TextEdits = {}
				if (title && baseTitle !== undefined) edits.title = { text: title, versions: [baseTitle, ...sent] }
				else if (title) updates.title = title
				if (description !== undefined) {
					// A tab too old to say what it replaces may not have been sent that text, so it can't save over one
					edits.description = { text: description, versions: baseDescription === undefined ? [] : [baseDescription, ...sent] }
				}
				if (actionData.storyType) updates.type = actionData.storyType
				const rules = await loadEstimateRules(prisma, projectId)
				// A type that takes no points (releases, and bugs and chores unless estimated) drops them
				if (actionData.storyType !== undefined && !isEstimable(actionData.storyType, rules)) {
					updates.points = null
				} else if (actionData.points !== undefined) {
					const points = parsePoints(actionData.points)
					const type =
						actionData.storyType ??
						(await prisma.story.findFirst({ where: { id: actionData.storyId, projectId }, select: { type: true } }))?.type
					const refusal = points === null || !isStoryType(type) ? null : pointsRefusal(points, type, rules)
					if (refusal) return data({ error: refusal }, { status: 400 })
					updates.points = points
				}
				if (actionData.deadline !== undefined) {
					updates.deadline = actionData.deadline === '' ? null : actionData.deadline
				}
				// Only releases have a deadline
				if (actionData.storyType !== undefined && actionData.storyType !== 'release') updates.deadline = null
				if (actionData.proofUrl !== undefined) updates.proofUrl = actionData.proofUrl === '' ? null : actionData.proofUrl
				// After the checks above, so a refused edit saves nothing
				if (edits.title || edits.description) {
					const result = await trackerDb.editText(actionData.storyId, edits)
					if (result === 'notFound') return data({ error: 'Story not found' }, { status: 404 })
					if (result === 'conflict') {
						return data({ error: KEPT_AS_DRAFT }, { status: 409 })
					}
				}
				const updated = await trackerDb.updateStory(actionData.storyId, updates)
				if (!updated) return data({ error: 'Story not found' }, { status: 404 })
				if (from && actionData.state !== undefined) {
					const landed = await applyStoryState(trackerDb, actionData.storyId, from, actionData.state)
					if (!landed) return await notLanded(actionData.storyId)
				}
				break
			}
			case 'toggleTask': {
				const { storyId, line, done, text } = actionData
				const result = await trackerDb.toggleTask(storyId, line, done, text)
				if (result.status === 'notFound') return data({ error: 'Story not found' }, { status: 404 })
				if (result.status === 'conflict') {
					return data({ error: 'That task has changed. Showing the latest version.' }, { status: 409 })
				}
				return data({ success: true, description: result.description })
			}
			case 'addLabel': {
				await trackerDb.addLabelToStory(actionData.storyId, actionData.labelId)
				break
			}
			case 'removeLabel': {
				await trackerDb.removeLabelFromStory(actionData.storyId, actionData.labelId)
				break
			}
			case 'createLabel': {
				const label = await trackerDb.findOrCreateLabel(actionData.name)
				await trackerDb.addLabelToStory(actionData.storyId, label.id)
				break
			}
			case 'reorder': {
				const { storyId, column, from, above, below, at, order } = actionData
				if (from && above && below && at !== undefined) {
					const placed = await placeStory(prisma, trackerDb, projectId, storyId, {
						placement: 'spot',
						from,
						column,
						above,
						below,
						at,
					})
					if (!placed.ok) return data({ error: dropRefusal(placed.reason, column), unsure: halfDone() }, { status: 409 })
				} else if (order !== undefined) {
					const result = await placeAt(prisma, trackerDb, projectId, storyId, order, column)
					if ('error' in result) return data({ error: result.error }, { status: result.status })
				} else return data({ error: 'Invalid action data' }, { status: 400 })
				break
			}
			case 'addComment': {
				// storyState was fetched in parallel above
				if (!storyState) {
					return data({ error: 'Story not found' }, { status: 404 })
				}
				await trackerDb.addComment(actionData.storyId, actionData.content)
				// The open card renders this list, so the new comment shows without a reopen
				return data({ success: true, comments: await trackerDb.getStoryComments(actionData.storyId) })
			}
			case 'close': {
				const { storyId, content } = actionData
				const result = await trackerDb.closeStory(storyId, content === '' ? undefined : content)
				if (result !== 'ok') return data({ error: closeRefusalText(result) }, { status: result === 'notFound' ? 404 : 409 })
				const closedAt = new Date()
				const comments = await trackerDb.getStoryComments(storyId)
				return data({ success: true, closedAt, comments, undo: trackerDb.undoStep() ?? undefined })
			}
			case 'undo': {
				const refusal = await undoStoryMove(prisma, trackerDb, projectId, actionData.storyId, actionData.moveId)
				// Not an error: the tab says it in its own words, and the board reloads to show what changed
				return data({ success: true, refused: refusal && undoRefusalText(refusal) })
			}
			case 'reopen': {
				const reopened = await trackerDb.reopenStory(actionData.storyId)
				// Already open is what was asked for
				if (!reopened && !(await trackerDb.getStoryState(actionData.storyId))) {
					return data({ error: 'Story not found' }, { status: 404 })
				}
				break
			}
			case 'setVelocity': {
				await prisma.project.update({ where: { id: projectId }, data: { velocityOverride: actionData.velocity } })
				projectChanged(prisma, projectId)
				break
			}
			case 'setPublic': {
				await prisma.project.update({ where: { id: projectId }, data: { isPublic: actionData.isPublic } })
				projectChanged(prisma, projectId)
				if (!actionData.isPublic) revokeViewersLater(context, projectId)
				break
			}
			case 'setBlocked': {
				const result = await trackerDb.setBlockedReason(actionData.storyId, actionData.reason, actionData.versions)
				if (result === 'notFound') return data({ error: 'Story not found' }, { status: 404 })
				if (result === 'conflict') return data({ error: KEPT_AS_DRAFT }, { status: 409 })
				break
			}
			case 'addBlocker': {
				const result = await trackerDb.addBlocker(actionData.storyId, parseStoryRef(actionData.blocker))
				if (!result.ok) return data({ error: result.error }, { status: result.status })
				break
			}
			case 'removeBlocker': {
				if (!(await trackerDb.removeBlocker(actionData.storyId, actionData.blockerId))) {
					return data({ error: 'Story not found' }, { status: 404 })
				}
				break
			}
			case 'revert': {
				const result = await revertStoryEvent(trackerDb, actionData.eventId)
				if ('error' in result) return data({ error: result.error }, { status: result.status })
				break
			}
			case 'addOwner': {
				const added = await trackerDb.addOwner(actionData.storyId, actionData.userId)
				if (!added) return data({ error: 'Story not found' }, { status: 404 })
				if (!added.ok) return data({ error: added.error }, { status: 400 })
				break
			}
			case 'removeOwner': {
				if (!(await trackerDb.removeOwner(actionData.storyId, actionData.userId))) {
					return data({ error: 'Story not found' }, { status: 404 })
				}
				break
			}
			case 'setRequester': {
				const requester = await resolveMember(prisma, projectId, { userId: actionData.userId })
				if (!requester.ok) return data({ error: requester.error }, { status: 400 })
				if (!(await trackerDb.setRequester(actionData.storyId, requester.member))) {
					return data({ error: 'Story not found' }, { status: 404 })
				}
				break
			}
			case 'createEpic': {
				const result = await createEpic(prisma, projectId, { name: actionData.name }, trackerDb.actor)
				if (!result.ok) return data({ error: result.error }, { status: result.status })
				break
			}
			case 'updateEpic': {
				const { epicId, name, description, rank } = actionData
				const result = await updateEpic(prisma, projectId, epicId, { name, description, rank }, trackerDb.actor)
				if (!result.ok) return data({ error: result.error }, { status: result.status })
				break
			}
			case 'deleteEpic': {
				const deleted = await deleteEpic(prisma, projectId, actionData.epicId, trackerDb.actor)
				if (!deleted) return data({ error: 'Epic not found' }, { status: 404 })
				break
			}
		}

		return data({ success: true, undo: trackerDb.undoStep() ?? undefined })
	} catch (error) {
		return data({ error: error instanceof Error ? error.message : 'An error occurred', unsure: true }, { status: 500 })
	}
}

const lightUp = (el: Element | null | undefined) =>
	el?.animate([{ backgroundColor: 'rgb(59 130 246 / 0.45)' }, {}], { duration: 1200, easing: 'ease-out' })

function usePendingDeletes() {
	const fetchers = useFetchers()
	return fetchers
		.filter(f => {
			// Only include if actively submitting (not idle)
			if (f.state === 'idle') return false
			if (!f.formData) return false
			try {
				const data = formDataToJson(f.formData)
				return data.type === 'delete'
			} catch {
				return false
			}
		})
		.map(f => {
			const data = formDataToJson(f.formData!)
			return data.storyId as string
		})
}

function usePendingTransitions() {
	const fetchers = useFetchers()
	return fetchers
		.filter(f => {
			// Only include if actively submitting (not idle)
			if (f.state === 'idle') return false
			if (!f.formData) return false
			try {
				const data = formDataToJson(f.formData)
				return data.type === 'transition'
			} catch {
				return false
			}
		})
		.map(f => {
			const data = formDataToJson(f.formData!)
			return {
				storyId: data.storyId as string,
				action: data.action as string,
			}
		})
}

interface PendingReorder extends Drop {
	storyId: string
}
const Reordered = z.object({ type: z.literal('reorder'), storyId: z.string() })

// A card scrolled to stops below the sticky iteration header, not under it
const UNDER_HEADER = 'scroll-mt-9'

const reorderFetcherKey = (storyId: string) => `reorder-${storyId}`

// Main Tracker Component
export default function Tracker() {
	const board = useLoaderData<typeof loader>()
	const {
		currentStories,
		iceboxStories,
		acceptedStories,
		doneStories: loadedDoneStories,
		doneWindow,
		labels,
		epics,
		epicAccepted,
		stats,
		project,
		linkedNumber,
		openDescription,
		linkedStory,
		closedStory,
		missingStory,
		people,
		me,
		access,
		readOnly,
		signedIn,
	} = board
	const boardPeople = useMemo(() => ({ people, me }), [people, me])
	const { projectId = '' } = useParams()
	const descriptions = useBoardDescriptions(projectId, openDescription ?? null)
	// Opening a story loads its comments; without this code, a first one opened offline would reload the page and lose the board
	usePreloadedRoute('routes/tracker.$projectId_.comments')
	const epicCount = readOnly && epics.length === 0 ? undefined : epics.length
	// This iteration's accepts, or the Done view's newest iterations once it has loaded them, and a linked older one
	const doneStories = useMemo(
		() => [...(loadedDoneStories ?? acceptedStories), ...(linkedStory ? [linkedStory] : [])],
		[loadedDoneStories, acceptedStories, linkedStory],
	)
	const viewer = useMemo(
		() => ({
			readOnly,
			signedIn,
			onTeam: access !== 'public',
			pointValues: project.pointValues,
			estimateBugsAndChores: project.estimateBugsAndChores,
			epicLabelIds: new Set(epics.map(e => e.labelId)),
		}),
		[readOnly, signedIn, access, project.pointValues, project.estimateBugsAndChores, epics],
	)
	const { isPublic } = usePublicBoard(project.isPublic)
	const [showShareDialog, setShowShareDialog] = useState(false)
	const boardPath = new URL(project.url).pathname
	const exportPath = readOnly ? undefined : `${boardPath}/export`
	const membersHref = access === 'public' ? undefined : `${boardPath}/members`
	const openShare = access === 'owner' ? () => setShowShareDialog(true) : undefined
	const settingsHref = access === 'owner' ? `${boardPath}/settings` : undefined

	const submit = useSubmit()
	const boardUrl = useBoardUrl({
		stories: useMemo(
			() => [
				...currentStories,
				...iceboxStories,
				...doneStories,
				...(epicAccepted?.stories ?? []),
				...(closedStory ? [closedStory] : []),
			],
			[currentStories, iceboxStories, doneStories, epicAccepted, closedStory],
		),
		linkedNumber,
		isInEpic: (story, epicId) => story.labels.some(l => l.id === epics.find(e => e.id === epicId)?.labelId),
	})
	const { storyNumber: expandedStoryNumber, epicId: openEpicId, changeView, openEpic } = boardUrl

	// Moves shown before the board has them, kept until it does
	const [pendingReordersMap, setPendingReordersMap] = useState<Map<string, PendingReorder>>(new Map())

	// Not read from the router's fetchers: a finished save leaves those before its reloaded board is drawn
	const [sentStories, setSentStories] = useState<Story[]>([])
	const pendingDeletes = usePendingDeletes()
	// Deleted for good: a save leaves the fetchers a moment before the board without the story is drawn
	const [deletedIds, setDeletedIds] = useState<ReadonlySet<string>>(new Set())
	const pendingTransitions = usePendingTransitions()

	const pendingReorders = useMemo(() => [...pendingReordersMap.values()], [pendingReordersMap])

	const { toast } = useToast()
	const allFetchers = useFetchers()

	// A fetcher per story, so a drag of another card never aborts this one
	const queuedReorders = useRef<Map<string, PendingReorder>>(new Map())
	// Sent and not yet reloaded; a fetcher shows up in the list only a render or more after it is sent
	const sentReorders = useRef<Map<string, PendingReorder>>(new Map())
	const [landedReorders, setLandedReorders] = useState<PendingReorder[]>([])
	// Every drag without an answer, the queued ones too, so Cmd+Z waits for the newest instead of undoing the one before
	const heldReorders = useRef<Map<PendingReorder, () => void>>(new Map())
	const releaseReorder = (move: PendingReorder | undefined) => {
		if (!move) return
		heldReorders.current.get(move)?.()
		heldReorders.current.delete(move)
	}
	useEffect(() => {
		const held = heldReorders.current
		const stop = onBoardAnswer(json => {
			const sent = Reordered.safeParse(json).data
			if (sent) releaseReorder(sentReorders.current.get(sent.storyId))
		})
		return () => {
			stop()
			for (const move of held.keys()) releaseReorder(move)
		}
	}, [])
	const sendReorder = useCallback(
		(move: PendingReorder) => {
			sentReorders.current.set(move.storyId, move)
			void submit(jsonToFormData({ type: 'reorder', ...move }), {
				method: 'POST',
				navigate: false,
				fetcherKey: reorderFetcherKey(move.storyId),
			}).finally(() => {
				// Refused or never sent: nobody heard an answer
				releaseReorder(move)
				// In a transition, as the router's own updates are, so it never renders before the board that has the move
				startTransition(() => setLandedReorders(prev => [...prev.filter(m => sentReorders.current.get(m.storyId) === m), move]))
			})
		},
		[submit],
	)
	// Answered once it is past submitting; the board reloads after that
	const isUnanswered = (storyId: string) =>
		sentReorders.current.has(storyId) && allFetchers.find(f => f.key === reorderFetcherKey(storyId))?.state !== 'loading'
	useEffect(() => {
		for (const move of landedReorders) {
			if (sentReorders.current.get(move.storyId) === move) sentReorders.current.delete(move.storyId)
		}
		for (const [storyId, move] of queuedReorders.current) {
			if (isUnanswered(storyId)) continue
			queuedReorders.current.delete(storyId)
			sendReorder(move)
		}
	}, [allFetchers, landedReorders, sendReorder])

	// A move is shown until the board has it, or until nothing is on its way that could still bring it
	useEffect(() => {
		const board = [...currentStories, ...iceboxStories]
		const isIdle = allFetchers.every(f => f.state === 'idle')
		const done = [...pendingReordersMap].filter(
			([storyId, move]) =>
				!sentReorders.current.has(storyId) &&
				!queuedReorders.current.has(storyId) &&
				(isIdle || applyDrop(board, storyId, move).length === 0),
		)
		if (done.length === 0) return
		setPendingReordersMap(
			prev => new Map([...prev].filter(([storyId, move]) => !done.some(d => d[0] === storyId && d[1] === move))),
		)
	}, [currentStories, iceboxStories, pendingReordersMap, allFetchers, landedReorders])

	// Stories closed here, by id: gone at once, until the board has heard. A navigation can drop the reload that would tell it
	const [justClosed, setJustClosed] = useState<ReadonlyMap<string, { number: number; closedAt: Date | null; isViewed: boolean }>>(
		new Map(),
	)

	// Map-based optimistic merge
	const { optimisticCurrentStories, optimisticIceboxStories, optimisticAcceptedStories } = useMemo(() => {
		// The server's copy of a new story replaces the one sent. Include doneStories so accepted stories can be shown via the toggle
		const allStories = [...sentStories, ...currentStories, ...iceboxStories, ...doneStories]
		const byId = new Map(allStories.map(s => [s.id, s]))

		// Remove pending deletes, and what was just closed
		for (const deletedId of [...pendingDeletes, ...deletedIds, ...justClosed.keys()]) {
			byId.delete(deletedId)
		}

		for (const pending of pendingReorders) {
			for (const story of applyDrop([...byId.values()], pending.storyId, pending)) byId.set(story.id, story)
		}

		// Apply pending state transitions optimistically (keep position unchanged)
		for (const pending of pendingTransitions) {
			const story = byId.get(pending.storyId)
			const newState = isTransitionAction(pending.action) ? ACTION_TO_STATE[pending.action] : undefined
			if (story && newState) {
				byId.set(pending.storyId, {
					...story,
					state: newState,
					startedAt: newState === 'started' ? new Date() : story.startedAt,
					startedBy: newState === 'started' ? null : story.startedBy,
					startedByPerson: newState === 'started' ? null : story.startedByPerson,
					startedByEmail: newState === 'started' ? null : story.startedByEmail,
					acceptedAt: newState === 'accepted' ? (story.acceptedAt ?? new Date()) : null,
					// Starting a story nobody owns makes it yours, as the server will
					owners: newState === 'started' && story.owners.length === 0 && me ? [me] : story.owners,
				})
			}
		}

		const updated = Array.from(byId.values())

		const currentSorted = updated.filter(s => isCurrentColumnState(s.state)).sort(compareCurrentOrder)

		return {
			// Current: work in progress first, then position
			optimisticCurrentStories: currentSorted,
			// Icebox: unscheduled only, in position order
			optimisticIceboxStories: updated.filter(s => s.state === 'unscheduled').sort(comparePosition),
			// Shown via the "Show X accepted stories" toggle and counted in the current iteration's points
			optimisticAcceptedStories: acceptedThisIteration(updated, project.calendar),
		}
	}, [
		currentStories,
		iceboxStories,
		doneStories,
		sentStories,
		pendingReorders,
		pendingDeletes,
		deletedIds,
		justClosed,
		pendingTransitions,
		project.calendar,
		me,
	])

	// Viewers and the public can't own stories, so they get no My work
	const meId = me?.userId ?? null
	const myWork = useMemo(
		() => (meId !== null && !readOnly ? groupMyWork(optimisticCurrentStories, meId) : null),
		[meId, readOnly, optimisticCurrentStories],
	)

	// ?view=mine means nothing to someone with no work of their own here
	const activeView = boardUrl.view === 'mine' && !myWork ? 'current' : boardUrl.view
	// This iteration's accepts plus the open epic's older ones, minus any just moved back onto the board
	const epicDone = useMemo(() => {
		const shown = new Set([...optimisticAcceptedStories, ...optimisticCurrentStories, ...optimisticIceboxStories].map(s => s.id))
		return [...optimisticAcceptedStories, ...(epicAccepted?.stories ?? []).filter(s => !shown.has(s.id))]
	}, [epicAccepted, optimisticAcceptedStories, optimisticCurrentStories, optimisticIceboxStories])
	// Mobile tab for switching between Current and Icebox
	// A new project opens on the Icebox, where its first story goes
	const openInIcebox = optimisticIceboxStories.some(s => s.number === expandedStoryNumber)
	// A closed story is in no list, so an open one stands above them
	const viewedStory = [...currentStories, ...iceboxStories].find(
		s => s.number === expandedStoryNumber && justClosed.get(s.id)?.isViewed,
	)
	const openClosed: Story | null = viewedStory
		? { ...viewedStory, state: 'closed' }
		: closedStory?.number === expandedStoryNumber && !justClosed.has(closedStory.id)
			? closedStory
			: null
	const openInCurrent =
		(openClosed !== null && !openInIcebox) || optimisticCurrentStories.some(s => s.number === expandedStoryNumber)
	const [mobileTab, setMobileTab] = useState<'current' | 'icebox'>(
		openInIcebox || (currentStories.length === 0 && iceboxStories.length === 0 && !readOnly) ? 'icebox' : 'current',
	)
	// The tab follows the open story, whether a link opened it or a live update moved it
	useLayoutEffect(() => {
		if (openInIcebox) setMobileTab('icebox')
		else if (openInCurrent) setMobileTab('current')
	}, [expandedStoryNumber, openInIcebox, openInCurrent])
	// Saved on the project; show the submitted value while it saves. null clears the override.
	const velocityFetcher = useFetcher({ key: 'set-velocity' })
	const pendingVelocity = velocityFetcher.formData ? formDataToJson(velocityFetcher.formData).velocity : undefined
	const velocity =
		typeof pendingVelocity === 'number' ? pendingVelocity : pendingVelocity === null ? project.computedVelocity : project.velocity
	const setVelocity = (value: number | null) =>
		velocityFetcher.submit(jsonToFormData({ type: 'setVelocity', velocity: value }), { method: 'POST' })
	// Mobile drawer state
	const [drawerOpen, setDrawerOpen] = useState(false)
	// Collapsed iterations
	const [collapsedIterations, setCollapsedIterations] = useState<Set<number>>(new Set())
	// Toggle for showing accepted stories in Current column
	const [showAccepted, setShowAccepted] = useState(false)
	// Velocity report view state
	const [showVelocityView, setShowVelocityView] = useState(false)

	// Pivotal's keys: a adds a story, / searches, ? lists them all
	useKeyboardShortcut(
		'a',
		useCallback(() => {
			if (!readOnly) setAddStoryTo({ column: 'icebox', title: '' })
		}, [readOnly]),
	)
	const [showShortcuts, setShowShortcuts] = useState(false)
	const [showSearchHelp, setShowSearchHelp] = useState(false)
	// On a phone the box is behind a button in the top bar
	const [searchOpen, setSearchOpen] = useState(false)
	const openSearch = () => {
		// In this tap, or a phone shows no keyboard
		flushSync(() => setSearchOpen(true))
		searchRef.current?.focus()
		searchRef.current?.select()
	}
	useKeyboardShortcut(
		'?',
		useCallback(() => setShowShortcuts(true), []),
	)
	const searchRef = useRef<HTMLInputElement>(null)
	useKeyboardShortcut(
		'/',
		useCallback(() => openSearch(), []),
	)

	// Group current stories into iterations based on velocity
	const iterations = useMemo(() => {
		return planIterations(optimisticCurrentStories, optimisticAcceptedStories, { velocity, calendar: project.calendar })
	}, [optimisticCurrentStories, optimisticAcceptedStories, velocity, project.calendar])

	const [backlogLimit, setBacklogLimit] = useState(LIST_WINDOW)
	const [iceboxLimit, setIceboxLimit] = useState(LIST_WINDOW)
	const navigation = useNavigation()
	// Stories added here since the page loaded; they show even past a column's "Show more" cut
	const [addedIds, setAddedIds] = useState<ReadonlySet<string>>(new Set())
	const shownIterations = useMemo(
		() =>
			windowIterations(
				iterations,
				backlogLimit,
				iteration => collapsedIterations.has(iteration.index),
				story => addedIds.has(story.id),
			),
		[iterations, backlogLimit, collapsedIterations, addedIds],
	)

	// Flatten visible iterations into a list for SortableContext and drag calculations
	// This ensures dnd-kit's item order matches DOM order (skipping collapsed iterations)
	const visibleCurrentStories = useMemo(() => {
		const visible: Story[] = []
		for (const iteration of shownIterations.shown) {
			if (!collapsedIterations.has(iteration.index)) {
				visible.push(...iteration.stories)
			}
		}
		visible.push(...shownIterations.kept)
		return visible
	}, [shownIterations, collapsedIterations])

	const projected = useMemo(() => projectedDates(iterations), [iterations])
	const epicDates = useMemo(() => epicProjections(iterations, optimisticIceboxStories), [iterations, optimisticIceboxStories])

	// Toggle iteration collapse
	const toggleIterationCollapse = (index: number) => {
		setCollapsedIterations(prev => {
			const next = new Set(prev)
			if (next.has(index)) {
				next.delete(index)
			} else {
				next.add(index)
			}
			return next
		})
	}
	const [selectedStories, setSelectedStories] = useState<Set<string>>(new Set())
	const [copyButtonText, setCopyButtonText] = useState('Copy for LLM')
	// The full add form: which column it adds to, and the title typed before it opened
	const [addStoryTo, setAddStoryTo] = useState<{ column: AddStoryDestination; title: string; clear?: () => void } | null>(null)
	const openDetails = (column: AddStoryDestination, title: string, clear: () => void) => setAddStoryTo({ column, title, clear })
	const search = useBoardSearch(boardUrl.query, boardUrl.search, expandedStoryNumber)
	const currentNumbers = useMemo(
		() => new Set(iterations.flatMap(i => (i.isCurrent ? i.stories.map(s => s.number) : []))),
		[iterations],
	)
	const loadedStories = useMemo(
		() =>
			new Map(
				[...doneStories, ...optimisticAcceptedStories, ...optimisticCurrentStories, ...optimisticIceboxStories].map(s => [
					s.id,
					s,
				]),
			),
		[doneStories, optimisticAcceptedStories, optimisticCurrentStories, optimisticIceboxStories],
	)
	const [activeStory, setActiveStory] = useState<Story | null>(null)
	const [draggingEpic, setDraggingEpic] = useState(false)
	useLiveBoard(board, { paused: activeStory !== null || draggingEpic })

	// Ref for story elements
	const storyRefs = useRef<Map<string, HTMLDivElement>>(new Map())

	// Build set of icebox story IDs for drag detection
	const iceboxStoryIds = useMemo(() => new Set(optimisticIceboxStories.map(s => s.id)), [optimisticIceboxStories])

	const columnOf = (id: string): BoardColumn | null =>
		id === 'icebox-column' || iceboxStoryIds.has(id)
			? 'icebox'
			: id === 'current-column' || optimisticCurrentStories.some(s => s.id === id)
				? 'current'
				: null
	const keyboardDrag = useKeyboardDrag(columnOf)

	// DnD sensors - require some movement before starting drag
	const sensors = useSensors(
		useSensor(PointerSensor, {
			activationConstraint: {
				distance: 8,
			},
		}),
		useSensor(TouchSensor, {
			activationConstraint: {
				delay: 250, // Hold 250ms to start drag - allows scroll to work
				tolerance: 5, // Allow 5px movement during delay
			},
		}),
		useSensor(KeyboardSensor, {
			coordinateGetter: keyboardDrag.coordinateGetter,
			keyboardCodes: boardKeyboardCodes,
		}),
	)
	const noSensors = useSensors()

	const closedInView = useRef(false)
	const handleExpandStory = (storyNumber: number | null) => {
		// The Esc that cancels a move leaves the open story open
		if (activeStory !== null) return
		if (storyNumber !== null) {
			boardUrl.openStory(storyNumber)
			return
		}
		const card = document.querySelector(`[data-card="${expandedStoryNumber}"]`)?.getBoundingClientRect()
		closedInView.current = card !== undefined && card.bottom > 0 && card.top < window.innerHeight
		boardUrl.closeStory()
	}

	// A link scrolls to its story at once; My work opens a story where it lives on the board, its iteration unfolded
	const [scrollToStory, setScrollToStory] = useState<{
		number: number
		smooth: boolean
		focus?: boolean
		flash?: boolean
	} | null>(linkedNumber === null ? null : { number: linkedNumber, smooth: false })
	const openOnBoard = (storyNumber: number | null) => {
		if (storyNumber === null) return
		const iteration = iterations.find(it => it.stories.some(s => s.number === storyNumber))
		if (iteration && collapsedIterations.has(iteration.index)) toggleIterationCollapse(iteration.index)
		setMobileTab('current')
		setScrollToStory({ number: storyNumber, smooth: true })
		boardUrl.openStory(storyNumber, 'current')
	}
	const openFound = (story: { number: number; state: string }) => {
		if (story.state !== 'accepted') return openOnBoard(story.number)
		setScrollToStory({ number: story.number, smooth: false })
		boardUrl.openStory(story.number, 'done')
	}
	// From a link inside an open story, which goes away with the focus
	const openLinked = (story: { number: number; state: string }) => {
		openFound(story)
		setScrollToStory({ number: story.number, smooth: story.state !== 'accepted', focus: true })
	}
	const latestOpenLinked = useRef(openLinked)
	latestOpenLinked.current = openLinked
	const boardStories = useMemo(
		() => ({
			open: [...optimisticCurrentStories, ...optimisticIceboxStories],
			openStory: (story: { number: number; state: string }) => latestOpenLinked.current(story),
		}),
		[optimisticCurrentStories, optimisticIceboxStories],
	)
	useEffect(() => {
		if (scrollToStory === null || scrollToStory.number !== expandedStoryNumber) return
		const card = document.querySelector(`[data-story-number="${scrollToStory.number}"]`)
		if (!card) return
		const still = !scrollToStory.smooth || window.matchMedia('(prefers-reduced-motion: reduce)').matches
		if (scrollToStory.focus) card.querySelector<HTMLElement>('[data-card]')?.focus({ preventScroll: true })
		if (scrollToStory.flash) lightUp(card.querySelector('[data-card]')?.firstElementChild)
		requestAnimationFrame(() => card.scrollIntoView({ behavior: still ? 'auto' : 'smooth', block: 'start' }))
		// The rest of Done lands above it, so scroll again once that has loaded
		if (activeView !== 'done' || loadedDoneStories !== null) setScrollToStory(null)
		// The limits, because a card past the cut is only drawn once its list has widened
	}, [scrollToStory, expandedStoryNumber, activeView, loadedDoneStories, backlogLimit, iceboxLimit])

	// Closing a story takes the focused control with it, so the focus goes back to its card, wherever that is now
	const lastExpanded = useRef(expandedStoryNumber)
	useEffect(() => {
		const closed = lastExpanded.current
		lastExpanded.current = expandedStoryNumber
		const inView = closedInView.current
		closedInView.current = false
		if (closed === null || expandedStoryNumber !== null) return
		const card = document.querySelector<HTMLElement>(`[data-card="${closed}"]`)
		if (search.query !== null && !card) document.querySelector<HTMLElement>('[aria-label="Search results"]')?.focus()
		// A long story shrinks to one line, so follow it, but not if they had scrolled on to others
		if (inView) (card?.closest('[data-story-number]') ?? card)?.scrollIntoView({ block: 'nearest' })
		if (document.activeElement === document.body) card?.focus({ preventScroll: true })
	}, [expandedStoryNumber])

	// With the lists it was reopened from, which don't show it yet
	const [reopened, setReopened] = useState<{ id: string; before: Story[] } | null>(null)
	// Cmd+Z undoes the newest change, so a message about an older one stops offering it
	const dropUndoKey = useRef(() => {})
	// Undo belongs to this board: its message goes when the board is left
	const dismissUndoable = useRef(() => {})
	useEffect(() => () => dismissUndoable.current(), [projectId])
	const showUndoable = (
		{ id, number, title }: { id: string | undefined; number: number; title: string },
		done: string,
		onView?: () => void,
	) => {
		const buttons = (isNewest: boolean) => (
			<div className='flex shrink-0 gap-1'>
				{onView && <ViewButton number={number} onView={onView} />}
				{id !== undefined && <UndoButton number={number} isNewest={isNewest} onUndo={() => undo.undo(id)} />}
			</div>
		)
		const message = toast({
			title: done,
			description: <StoryLine>{title}</StoryLine>,
			action: buttons(true),
			duration: UNDO_MESSAGE_MS,
			low: true,
		})
		dropUndoKey.current = () => message.update({ action: buttons(false) })
		dismissUndoable.current = message.dismiss
	}
	// Undone on the server; shown once the board has them back. Several quick ones can come with one load
	const [undone, setUndone] = useState<{ steps: UndoStep[]; before: Story[] | null } | null>(null)
	const undo = useUndo(projectId, {
		onDoubt: () => dropUndoKey.current(),
		onChange: step => {
			dropUndoKey.current()
			// Closing has its own message
			if (step.to === 'accepted' || step.to === 'rejected') showUndoable(step, didText(step))
		},
		onUndone: step => {
			// The board shows its own idea of these until it hears more
			setJustClosed(prev => new Map([...prev].filter(([id]) => id !== step.storyId)))
			setPendingReordersMap(prev => new Map([...prev].filter(([id]) => id !== step.storyId)))
			setReopened(prev => (prev?.id === step.storyId ? null : prev))
			setUndone(prev => ({ steps: [...(prev?.steps ?? []), step], before: currentStories }))
		},
		onRefused: (step, reason) =>
			toast({ title: reason, description: <StoryLine>{`TR-${step.number} ${step.title}`}</StoryLine>, low: true }),
	})
	useEffect(() => {
		if (!undone || undone.before === currentStories) return
		const { steps, before } = undone
		const last = steps[steps.length - 1]
		if (last.projectId !== projectId) return setUndone(null)
		// A load from before the undo can come in first, with the story still where it was
		const shown = [...currentStories, ...iceboxStories].find(s => s.id === last.storyId)
		if (before !== null && (shown?.state ?? 'gone') !== (isSettled(last.from) ? 'gone' : last.from)) return
		// Someone who went on typing elsewhere stays there
		const isTyping = isTypingTarget(document.activeElement)
		if (before !== null) {
			// Whatever could hide the card gives way first
			const inIcebox = iceboxStories.some(s => s.id === last.storyId)
			const iteration = iterations.find(it => it.stories.some(s => s.id === last.storyId))
			if (iteration && !isTyping && collapsedIterations.has(iteration.index)) toggleIterationCollapse(iteration.index)
			if (!isTyping && (inIcebox || iteration)) setMobileTab(inIcebox ? 'icebox' : 'current')
			setAddedIds(prev => new Set([...prev, ...steps.map(s => s.storyId)]))
			setUndone({ steps, before: null })
			return
		}
		setUndone(null)
		const cardOf = (step: UndoStep) =>
			[...document.querySelectorAll<HTMLElement>(`[data-card="${step.number}"]`)].find(c => c.offsetParent !== null)
		for (const step of steps) lightUp(cardOf(step)?.firstElementChild)
		const card = isTyping ? undefined : cardOf(last)
		if (card) {
			const { top, bottom, height } = card.getBoundingClientRect()
			const still = window.matchMedia('(prefers-reduced-motion: reduce)').matches
			// Clear of the headers above and of the message below
			if (top < 130 || bottom > window.innerHeight - 110)
				card.scrollIntoView({ behavior: still ? 'auto' : 'smooth', block: height > window.innerHeight / 2 ? 'start' : 'center' })
			const target = card.tabIndex === 0 ? card : card.querySelector('a')
			if (!card.contains(document.activeElement)) target?.focus({ preventScroll: true })
		}
		toast({
			title: steps.length === 1 ? `Undone: ${doingText(last)}` : `Undone: ${steps.length} changes`,
			description: <StoryLine>{steps.length === 1 ? last.title : steps.map(doingText).join(', ')}</StoryLine>,
			// From Done, My work or a search the story may be out of sight
			action: card ? undefined : (
				<ViewButton number={last.number} onView={() => latestOpenLinked.current({ number: last.number, state: last.from })} />
			),
			duration: card ? undefined : UNDO_MESSAGE_MS,
			low: true,
		})
	}, [undone, projectId, currentStories, iceboxStories, iterations, collapsedIterations, toast])
	// Changed again by someone in that moment, it never shows as undone
	useEffect(() => {
		if (!undone) return
		const giveUp = setTimeout(() => setUndone(prev => (prev === undone ? null : prev)), UNDO_MESSAGE_MS)
		return () => clearTimeout(giveUp)
	}, [undone])
	const isDragging = activeStory !== null || draggingEpic
	const undoNewest = undo.undo
	useKeyboardShortcut(
		'z',
		useCallback(() => {
			if (!readOnly && !isDragging) undoNewest()
		}, [readOnly, isDragging, undoNewest]),
		{ mod: true },
	)
	useCloseAnswers({
		close: (storyId, closedAt, undoId) => {
			setReopened(prev => (prev?.id === storyId ? null : prev))
			const story = [...currentStories, ...iceboxStories].find(s => s.id === storyId)
			if (!story) return
			const { number, title } = story
			// Focus goes on to the next card in view, so closing several stays in one place
			const cards = [...document.querySelectorAll<HTMLElement>('[data-story-number] > [data-card]')].filter(c => c.offsetParent)
			const at = cards.findIndex(c => c.dataset.card === String(number))
			const next = at < 0 ? undefined : (cards[at + 1] ?? cards[at - 1])
			const hadFocus = document.activeElement === document.body || cards[at]?.contains(document.activeElement)
			search.opened.current = null
			// Selected, it would still be counted
			setSelectedStories(prev => new Set([...prev].filter(id => id !== storyId)))
			setJustClosed(prev => new Map(prev).set(storyId, { number, closedAt, isViewed: false }))
			if (next && hadFocus) {
				next.focus({ preventScroll: true })
				// Once the closed card is gone from above it
				requestAnimationFrame(() => next.scrollIntoView({ block: 'nearest' }))
			}
			showUndoable({ id: undoId, number, title }, `Closed TR-${number}`, () => {
				setJustClosed(prev => {
					const closed = prev.get(storyId)
					return closed ? new Map(prev).set(storyId, { ...closed, isViewed: true }) : prev
				})
				latestOpenLinked.current({ number, state: 'closed' })
			})
		},
		delete: storyId => setDeletedIds(prev => new Set(prev).add(storyId)),
		reopen: storyId => {
			setJustClosed(prev => new Map([...prev].filter(([id]) => id !== storyId)))
			setReopened({ id: storyId, before: currentStories })
		},
	})
	// The URL lets go of a closed story only once the board has loaded: a navigation would cut that load short
	useEffect(() => {
		const board = [...currentStories, ...iceboxStories]
		const done = [...justClosed].filter(([id, { number, closedAt, isViewed }]) => {
			const story = board.find(s => s.id === id)
			// Changed after the close and here again: someone reopened it
			if (story) return closedAt !== null && story.updatedAt > closedAt
			if (number !== expandedStoryNumber || isViewed) return true
			boardUrl.closeStory()
			return false
		})
		if (done.length > 0) setJustClosed(prev => new Map([...prev].filter(([id]) => !done.some(d => d[0] === id))))
	}, [justClosed, currentStories, iceboxStories, expandedStoryNumber])
	// The reopened card is a new one in the icebox, so the view and the focus follow it there
	useEffect(() => {
		if (!reopened || reopened.before === currentStories) return
		const story = iceboxStories.find(s => s.id === reopened.id)
		// Someone planned it before the board had it back
		if (!story && currentStories.some(s => s.id === reopened.id)) setReopened(null)
		if (!story) return
		setReopened(null)
		setMoveNote(`Reopened ${story.title} in the icebox`)
		if (story.number !== expandedStoryNumber) return
		setScrollToStory({ number: story.number, smooth: true, focus: document.activeElement === document.body, flash: true })
	}, [reopened, currentStories, iceboxStories, expandedStoryNumber])

	const handleSelectStory = (id: string, multi: boolean) => {
		setSelectedStories(prev => {
			const next = new Set(prev)
			if (next.has(id)) {
				next.delete(id)
			} else {
				if (!multi) {
					next.clear()
				}
				next.add(id)
			}
			return next
		})
	}

	const deselectAll = () => setSelectedStories(new Set())

	// Format stories as markdown for LLM export
	const formatStoriesForLLM = (stories: Story[], textOf: (story: Story) => string): string => {
		// Sort by story number for predictable output
		const sortedStories = [...stories].sort((a, b) => a.number - b.number)

		const lines: string[] = [`# Selected Stories (${sortedStories.length})`, '']

		for (const story of sortedStories) {
			lines.push(`## #${story.number}: ${story.title}`)

			// Build the info line with required fields
			const infoParts = [`**Type:** ${story.type}`, `**State:** ${story.state}`]

			// Add optional fields only if present/truthy
			if (story.points !== null) {
				infoParts.push(`**Points:** ${story.points}`)
			}
			if (story.priority) {
				infoParts.push(`**Priority:** yes`)
			}
			lines.push(infoParts.join(' | '))

			// Labels - only if non-empty
			if (story.labels.length > 0) {
				lines.push(`**Labels:** ${story.labels.map(l => l.name).join(', ')}`)
			}

			// Deadline - only if present
			if (story.deadline) {
				lines.push(`**Deadline:** ${story.deadline}`)
			}

			// Description - only if non-empty
			const description = textOf(story).trim()
			if (description) {
				lines.push('')
				lines.push(description)
			}

			lines.push('')
			lines.push('---')
			lines.push('')
		}

		// Remove trailing separator and empty lines
		while (lines.length > 0 && (lines[lines.length - 1] === '' || lines[lines.length - 1] === '---')) {
			lines.pop()
		}

		return lines.join('\n')
	}

	// Copy selected stories to clipboard for LLM
	const isCopying = useRef(false)
	const handleCopyForLLM = async () => {
		// Gather all stories from all sources
		const loaded = [...currentStories, ...iceboxStories, ...doneStories, ...epicDone]
		const allStories = [...new Map(loaded.map(s => [s.id, s])).values()]
		const selectedStoryObjects = allStories.filter(s => selectedStories.has(s.id))

		if (selectedStoryObjects.length === 0) {
			toast({
				title: 'No stories to copy',
				description: 'Select some stories first',
				variant: 'destructive',
			})
			return
		}

		if (isCopying.current) return
		isCopying.current = true
		setCopyButtonText('Copying...')
		let isMissing = false
		const markdown = descriptions.store.loadAll(selectedStoryObjects.map(wantedOf)).then(isLoaded => {
			isMissing = !isLoaded
			if (isMissing) throw new Error('The descriptions did not load')
			return formatStoriesForLLM(selectedStoryObjects, story => descriptions.store.get(story.id)?.text ?? '')
		})

		try {
			await copyLater(markdown)
			setCopyButtonText('Copied!')
			toast({
				title: 'Copied to clipboard',
				description: `${selectedStoryObjects.length} ${selectedStoryObjects.length === 1 ? 'story' : 'stories'} copied as markdown`,
			})

			// Revert button text after 2 seconds
			setTimeout(() => {
				setCopyButtonText('Copy for LLM')
			}, 2000)
		} catch (error) {
			setCopyButtonText('Copy for LLM')
			toast({
				title: 'Failed to copy',
				description: isMissing
					? 'The descriptions did not load. Please try again.'
					: 'Could not access clipboard. Please try again.',
				variant: 'destructive',
			})
		} finally {
			isCopying.current = false
		}
	}

	// React calls it with null when a card goes, so the map only ever holds drawn cards, unsaved ones included
	const getStoryRef = (storyId: string) => (el: HTMLDivElement | null) => {
		if (el) {
			storyRefs.current.set(storyId, el)
		} else {
			storyRefs.current.delete(storyId)
		}
	}

	// Shows where a just added or planned story went: its card lights up, or on a phone the tab it went to
	const [revealStoryId, setRevealStoryId] = useState<string | null>(null)
	const currentTabRef = useRef<HTMLButtonElement>(null)
	useEffect(() => {
		if (revealStoryId === null) return
		const card = storyRefs.current.get(revealStoryId)
		const onBoard = [...optimisticCurrentStories, ...optimisticIceboxStories].some(s => s.id === revealStoryId)
		// On the board but not drawn, as in a folded iteration: give up now rather than scroll to it when that unfolds
		if (card || onBoard) setRevealStoryId(null)
		if (!card) return
		const visible = card.offsetParent !== null
		if (visible) card.scrollIntoView({ block: 'nearest' })
		const target = visible ? card.firstElementChild : currentTabRef.current
		lightUp(target)
	}, [revealStoryId, optimisticCurrentStories, optimisticIceboxStories])

	// DnD handlers
	// Issue #19: Add proper type guards instead of `as` assertions
	const [movingByKeyboard, setMovingByKeyboard] = useState(false)
	useKeyboardDragCancel(movingByKeyboard)
	// The card was hidden while it moved, and across columns it is a new one, so it lost the focus
	const movedCard = (storyId: string) => storyRefs.current.get(storyId)?.querySelector<HTMLElement>('[role="button"]')
	const refocusCard = (storyId: string) => {
		if (movingByKeyboard)
			refocusMoved(
				() => movedCard(storyId),
				() => (behindDialog.current = storyId),
			)
	}
	// A dialog opened mid-move gives the focus back to nothing, as the card was hidden then
	const behindDialog = useRef<string | null>(null)
	const focusBehindDialog = (event: Event) => {
		const card = behindDialog.current === null ? null : movedCard(behindDialog.current)
		behindDialog.current = null
		if (!card) return
		event.preventDefault()
		card.focus()
	}

	const handleDragStart = (event: DragStartEvent) => {
		setMovingByKeyboard(event.activatorEvent instanceof KeyboardEvent)
		const storyData = event.active.data.current?.story
		if (storyData && typeof storyData === 'object' && 'id' in storyData) {
			setActiveStory(storyData as Story)
		} else {
			setActiveStory(null)
		}
	}

	const moveStory = (dropped: PendingReorder) => {
		setMoveNote('')
		// Until the board has an earlier move across, a second one inside the new column still has to bring it there
		const earlier = pendingReordersMap.get(dropped.storyId)
		const move = earlier && dropped.from === dropped.column ? { ...dropped, from: earlier.from } : dropped
		// The latest move goes last, as it was made on top of the others
		setPendingReordersMap(prev => {
			const next = new Map(prev)
			next.delete(move.storyId)
			return next.set(move.storyId, move)
		})
		// One move per story on the wire, so a quick second move can't land before the first
		heldReorders.current.set(move, holdSaves())
		if (isUnanswered(move.storyId)) {
			releaseReorder(queuedReorders.current.get(move.storyId))
			queuedReorders.current.set(move.storyId, move)
		} else {
			sendReorder(move)
		}
	}

	// What a screen reader hears about a move, besides the drag itself
	const [moveNote, setMoveNote] = useState('')
	const refusals = useRef(new Set<unknown>())
	useEffect(() => {
		for (const { key, data } of allFetchers) {
			if (!key.startsWith(reorderFetcherKey('')) || refusals.current.has(data)) continue
			if (typeof data !== 'object' || data === null || !('error' in data)) continue
			refusals.current.add(data)
			const title = latest.current.announced(key.slice(reorderFetcherKey('').length))?.title
			setMoveNote(`${title ?? 'The story'} was not moved.`)
		}
	}, [allFetchers])
	const handlePlan = (story: Story) => {
		const top = optimisticCurrentStories.find(s => s.state === 'unstarted')
		const spot = dropSpot(optimisticCurrentStories, story.id, 'unstarted', top?.id ?? null, 'before')
		if (!spot) return
		moveStory({ storyId: story.id, from: 'icebox', column: 'current', ...spot })
		setMoveNote(`Moved ${story.title} to the backlog`)
		setRevealStoryId(story.id)
		// The card leaves with its button, so focus goes on to the next icebox card on screen, in the column or an epic
		const onScreen = optimisticIceboxStories.filter(s => storyRefs.current.has(s.id))
		const index = onScreen.findIndex(s => s.id === story.id)
		const next = onScreen[index + 1] ?? onScreen[index - 1]
		requestAnimationFrame(() => {
			const card = storyRefs.current.get(next ? next.id : story.id)
			card?.querySelector<HTMLElement>(next ? '[data-plan]' : '[role="button"]')?.focus({ preventScroll: true })
		})
	}

	const handleAdded = (column: AddStoryDestination, form: NewStoryForm, saved: Promise<void>) => {
		const storyId = form.id
		setSentStories(prev => [...prev, sentStory(form)])
		void saved.finally(() => {
			// In a transition, as the router's own updates are, so it never goes before the board that has the story is drawn
			startTransition(() => setSentStories(prev => prev.filter(s => s.id !== storyId)))
		})
		// Search results would hide the new story
		search.clear()
		setAddedIds(prev => new Set(prev).add(storyId))
		setMobileTab(column)
		setRevealStoryId(storyId)
	}

	// Where a story would go; null outside the two columns, as over the locked accepted and Done cards
	const dropAt = (active: Active, over: Over) => {
		const storyId = String(active.id)
		const overId = keyboardDrag.overId(over)
		const story = [...optimisticCurrentStories, ...optimisticIceboxStories].find(s => s.id === storyId)
		const fromColumn = columnOf(storyId)
		const toColumn = columnOf(overId)
		if (!story || !fromColumn || !toColumn) return null
		const target = toColumn === 'icebox' ? optimisticIceboxStories : optimisticCurrentStories
		// Same column: the sortable preview decides. Across columns there is none, so the pointer's half of the target card does,
		// and the keyboard drops above it
		const dragged = movingByKeyboard ? null : active.rect.current.translated
		const placement: DropPlacement =
			fromColumn === toColumn
				? sameColumnPlacement(target, storyId, overId)
				: dragged && dragged.top + dragged.height / 2 > over.rect.top + over.rect.height / 2
					? 'after'
					: 'before'
		const state: StoryState = toColumn === 'icebox' ? 'unscheduled' : fromColumn === 'icebox' ? 'unstarted' : story.state
		const onColumn = overId === 'current-column' || overId === 'icebox-column'
		return { story, fromColumn, toColumn, target, state, overId: onColumn ? null : overId, placement }
	}

	const handleDragEnd = (event: DragEndEvent) => {
		setActiveStory(null)
		setMovingByKeyboard(false)
		keyboardDrag.reset()
		refocusCard(String(event.active.id))

		const drop = event.over && dropAt(event.active, event.over)
		if (!drop) return
		const { story, fromColumn, toColumn, target, state, overId, placement } = drop
		const landing = dropLanding(target, story.id, state, overId, placement)
		const spot = dropSpot(target, story.id, state, overId, placement)
		if (!landing || !spot || (fromColumn === toColumn && !landing.moved)) return

		moveStory({ storyId: story.id, from: fromColumn, column: toColumn, ...spot })

		const isTargetIcebox = toColumn === 'icebox'
		// Mobile: auto-switch tab to follow the dragged story
		if (typeof window !== 'undefined' && window.matchMedia('(max-width: 639px)').matches) {
			if (isTargetIcebox && mobileTab === 'current') {
				setMobileTab('icebox')
			} else if (!isTargetIcebox && mobileTab === 'icebox') {
				setMobileTab('current')
			}
		}
	}

	const handleDragCancel = (event: DragCancelEvent) => {
		setActiveStory(null)
		setMovingByKeyboard(false)
		refocusCard(String(event.active.id))
		keyboardDrag.reset()
	}

	const announced = (id: string) => {
		const story = [...optimisticCurrentStories, ...optimisticIceboxStories, ...doneStories].find(s => s.id === id)
		return story && { title: story.title, column: `${columnOf(id) ?? 'done'}-column` }
	}
	const landsBy = (active: Active, over: Over) => {
		const shownOver = keyboardDrag.overId(over)
		const drop = dropAt(active, over)
		if (!drop) return shownOver
		const { story, fromColumn, toColumn, target, state, overId, placement } = drop
		const landing = dropLanding(target, story.id, state, overId, placement)
		if (!landing) return shownOver
		const { above, below, moved } = landing
		if (fromColumn === toColumn && !moved) return story.id
		// The one it is over, unless the board keeps it apart from that one
		if (overId === null ? !below : overId === above?.id || overId === below?.id) return shownOver
		return above?.id ?? below?.id ?? shownOver
	}
	// One set for the page's life, so a live update mid-move can't make it forget the move
	const latest = useRef({ announced, landsBy })
	latest.current = { announced, landsBy }
	const announcements = useMemo(
		() =>
			storyAnnouncements(
				id => latest.current.announced(id),
				(active, over) => latest.current.landsBy(active, over),
			),
		[],
	)

	const iceboxWindow = windowList(optimisticIceboxStories, iceboxLimit, s => addedIds.has(s.id))
	const shownIceboxStories = [...iceboxWindow.shown, ...iceboxWindow.kept]
	// A card in either column; To backlog only shows on icebox stories
	const columnCard = (story: Story) => (
		<div key={story.id} ref={getStoryRef(story.id)} data-story-number={story.number} className={UNDER_HEADER}>
			<StoryCard
				story={story}
				onPlan={handlePlan}
				isSelected={selectedStories.has(story.id)}
				onSelect={handleSelectStory}
				isExpanded={expandedStoryNumber === story.number}
				onExpand={handleExpandStory}
				allLabels={labels}
				isOptimistic={pendingReorders.some(p => p.storyId === story.id) || pendingTransitions.some(p => p.storyId === story.id)}
				projectedDate={projected.get(story.id)}
			/>
		</div>
	)
	// One flat keyed list, so an added card keeps its open edit when Show more reaches it
	const iceboxCards = [
		...iceboxWindow.shown.map(columnCard),
		<ShowMore key='show-more' hidden={iceboxWindow.hidden} onShowMore={() => setIceboxLimit(n => n + LIST_WINDOW)} />,
		...iceboxWindow.kept.map(columnCard),
	]
	// A linked story can be in any state
	const shownDoneStories = useMemo(() => doneStories.filter(s => s.state === 'accepted'), [doneStories])
	// A link to a story past the shown window (?story=) widens it before paint, so the card renders and the scroll finds it
	useLayoutEffect(() => {
		if (expandedStoryNumber === null) return
		const isOpen = (s: Story) => s.number === expandedStoryNumber
		const backlog = iterations.filter(i => !i.isCurrent).flatMap(i => i.stories)
		const backlogIndex = backlog.findIndex(s => isOpen(s) && !addedIds.has(s.id))
		if (backlogIndex >= 0) setBacklogLimit(n => Math.max(n, backlogIndex + 1))
		const iceboxIndex = optimisticIceboxStories.findIndex(s => isOpen(s) && !addedIds.has(s.id))
		if (iceboxIndex >= 0) setIceboxLimit(n => Math.max(n, iceboxIndex + 1))
	}, [expandedStoryNumber, iterations, optimisticIceboxStories, addedIds])
	const projectIsEmpty =
		!readOnly && optimisticCurrentStories.length === 0 && optimisticIceboxStories.length === 0 && stats.doneCount === 0

	return (
		<BoardViewerProvider value={viewer}>
			<BoardDataProvider people={boardPeople} stories={boardStories} descriptions={descriptions}>
				<DndContext
					id='tracker-dnd'
					sensors={readOnly ? noSensors : sensors}
					collisionDetection={keyboardDrag.collisionDetection}
					onDragStart={handleDragStart}
					onDragEnd={handleDragEnd}
					onDragCancel={handleDragCancel}
					accessibility={{ announcements, screenReaderInstructions, restoreFocus: false }}
				>
					<div className="h-screen flex bg-slate-950 text-slate-200 overflow-hidden font-['JetBrains_Mono',_'SF_Mono',_'Fira_Code',_monospace]">
						{/* Left Sidebar - hidden on mobile */}
						<div className='hidden md:flex'>
							<Sidebar
								projectName={project.name}
								activeView={activeView}
								onViewChange={changeView}
								onVelocityClick={() => setShowVelocityView(true)}
								stats={stats}
								isPublic={isPublic}
								onShareClick={openShare}
								membersHref={membersHref}
								memberCount={project.memberCount}
								settingsHref={settingsHref}
								exportPath={exportPath}
								onShortcutsClick={() => setShowShortcuts(true)}
								myWorkCount={myWork ? myWorkCount(myWork) : undefined}
								epicCount={epicCount}
							/>
						</div>

						{/* Mobile Drawer */}
						<MobileDrawer isOpen={drawerOpen} onClose={() => setDrawerOpen(false)}>
							<Sidebar
								projectName={project.name}
								activeView={activeView}
								onViewChange={changeView}
								onVelocityClick={() => setShowVelocityView(true)}
								stats={stats}
								onNavigate={() => setDrawerOpen(false)}
								myWorkCount={myWork ? myWorkCount(myWork) : undefined}
								epicCount={epicCount}
								isPublic={isPublic}
								onShareClick={openShare}
								membersHref={membersHref}
								memberCount={project.memberCount}
								settingsHref={settingsHref}
								exportPath={exportPath}
								className='w-full'
							/>
						</MobileDrawer>

						{/* Main Content */}
						<div className='flex-1 flex flex-col overflow-hidden'>
							{/* Selection bar sits in the flow so it never covers the board */}
							{selectedStories.size > 0 && (
								<div className='flex items-center gap-2 sm:gap-4 px-2 sm:px-4 py-1.5 bg-blue-900/60 border-b border-blue-800'>
									<span className='text-sm font-medium text-blue-100'>
										{selectedStories.size} {selectedStories.size === 1 ? 'story' : 'stories'} selected
									</span>
									<Button
										size='sm'
										variant='ghost'
										onClick={deselectAll}
										className='text-blue-200 hover:text-white hover:bg-blue-800'
									>
										Deselect all
									</Button>
									<div className='flex-1' />
									<Button
										size='sm'
										variant='ghost'
										onClick={handleCopyForLLM}
										className='text-blue-200 hover:text-white hover:bg-blue-800'
									>
										{copyButtonText}
									</Button>
								</div>
							)}
							<ImportResultBanner />
							{missingStory && boardUrl.isLinkTo(missingStory.number) && (
								<MissingStory story={missingStory} onDismiss={boardUrl.closeStory} />
							)}
							{/* One bar on a phone, where the search opens over the project's name */}
							<div className='relative z-30 shrink-0'>
								{/* Mobile Header with hamburger */}
								<div className='md:hidden flex items-center gap-3 px-3 py-2 border-b border-slate-700 bg-slate-900'>
									<button
										onClick={() => setDrawerOpen(true)}
										className='p-1.5 hover:bg-slate-700 rounded transition-colors'
										aria-label='Open navigation menu'
									>
										<Menu className='h-5 w-5 text-slate-300' />
									</button>
									{readOnly ? (
										<>
											<Link to='/' className='shrink-0' aria-label='opentracker home'>
												<Wordmark className='text-sm' />
											</Link>
											<span className='min-w-0 flex-1 truncate text-sm text-slate-400'>{project.name}</span>
											{!signedIn && (
												<Link
													to='/signup'
													className='shrink-0 rounded bg-blue-600 px-2.5 py-1 text-xs font-semibold text-white hover:bg-blue-500'
												>
													Sign up
												</Link>
											)}
										</>
									) : (
										<span className='min-w-0 flex-1 truncate text-sm font-semibold text-slate-100'>{project.name}</span>
									)}
									{!projectIsEmpty && (
										<button
											type='button'
											onClick={openSearch}
											aria-label='Search'
											className='-mr-1 rounded p-2 text-slate-300 transition-colors hover:bg-slate-700'
										>
											<Search className='h-4 w-4' />
										</button>
									)}
								</div>
								{!projectIsEmpty && (
									<SearchBox
										search={search}
										inputRef={searchRef}
										labels={labels}
										open={searchOpen}
										onOpenChange={setSearchOpen}
										onHelp={() => setShowSearchHelp(true)}
									/>
								)}
							</div>

							{/* Mobile Tabs - only visible on mobile when in current view */}
							{activeView === 'current' && search.query === null && (
								<div className='md:hidden flex border-b border-slate-700 bg-slate-900'>
									<button
										ref={currentTabRef}
										onClick={() => setMobileTab('current')}
										className={`flex-1 px-2 py-2 text-sm font-medium whitespace-nowrap transition-colors ${
											mobileTab === 'current'
												? 'text-slate-100 border-b-2 border-blue-500'
												: 'text-slate-400 hover:text-slate-200'
										}`}
									>
										Current / Backlog <span className='text-slate-500'>{optimisticCurrentStories.length}</span>
									</button>
									<button
										onClick={() => setMobileTab('icebox')}
										className={`flex-1 px-2 py-2 text-sm font-medium whitespace-nowrap transition-colors ${
											mobileTab === 'icebox' ? 'text-slate-100 border-b-2 border-blue-500' : 'text-slate-400 hover:text-slate-200'
										}`}
									>
										Icebox <span className='text-slate-500'>{optimisticIceboxStories.length}</span>
									</button>
								</div>
							)}

							{search.query !== null && (
								<SearchResults
									search={search}
									query={search.query}
									loaded={loadedStories}
									currentNumbers={currentNumbers}
									onOpen={openFound}
									onIncludeDone={() => boardUrl.search(`includedone:true ${search.query}`)}
									onOnlyClosed={() => boardUrl.search(amongClosed(search.query ?? ''))}
									onHelp={() => setShowSearchHelp(true)}
								/>
							)}
							{/* Hidden under search results, not removed, so Back finds the columns as they were left */}
							<div className={search.query === null ? 'flex-1 flex gap-2 overflow-hidden' : 'hidden'}>
								<HoldTyping />
								{/* Current + Icebox side by side - Desktop shows both, Mobile shows based on tab */}
								{activeView === 'current' && (
									<>
										{/* Current Column */}
										<div
											className={`flex-1 min-w-0 border-r-2 border-slate-700 flex flex-col bg-slate-900/50 ${
												mobileTab === 'current' ? 'flex' : 'hidden sm:flex'
											}`}
										>
											<div className='flex h-11 shrink-0 items-center gap-2 px-3 border-b border-slate-700 bg-slate-900'>
												<span className='hidden sm:inline text-sm font-semibold text-slate-200'>Current / Backlog</span>
												<span className='hidden sm:inline text-xs text-slate-500'>{optimisticCurrentStories.length}</span>
												<div className='flex-1' />
												<VelocityControl velocity={velocity} onChange={setVelocity} window={project.velocityWindow} />
											</div>
											{!readOnly && <AddStoryRow column='current' onAdded={handleAdded} onDetails={openDetails} />}

											<div className='flex-1 overflow-y-auto'>
												{openClosed && columnCard(openClosed)}
												{/* Show accepted stories toggle */}
												{optimisticAcceptedStories.length > 0 && (
													<button
														onClick={() => setShowAccepted(!showAccepted)}
														aria-expanded={showAccepted}
														className='w-full px-3 py-1.5 text-xs text-left text-green-400 hover:bg-green-900/20 border-b border-slate-700/50 transition-colors'
													>
														{showAccepted ? 'Hide' : 'Show'} {optimisticAcceptedStories.length} accepted{' '}
														{optimisticAcceptedStories.length === 1 ? 'story' : 'stories'}
													</button>
												)}

												{/* Accepted stories (when expanded), and an open one, which never vanishes mid-edit */}
												{optimisticAcceptedStories
													.filter(story => showAccepted || story.number === expandedStoryNumber)
													.map(story => (
														<div key={story.id} ref={getStoryRef(story.id)} data-story-number={story.number}>
															<StoryCard
																isQuiet={expandedStoryNumber !== story.number}
																story={story}
																isSelected={selectedStories.has(story.id)}
																onSelect={handleSelectStory}
																isExpanded={expandedStoryNumber === story.number}
																onExpand={handleExpandStory}
																allLabels={labels}
																isOptimistic={
																	pendingReorders.some(p => p.storyId === story.id) ||
																	pendingTransitions.some(p => p.storyId === story.id)
																}
															/>
														</div>
													))}

												<DroppableColumn id='current-column' stories={visibleCurrentStories}>
													{/* One flat keyed list, so a card that changes iteration keeps its open edit and focus */}
													{iterations.length > 0
														? [
																...shownIterations.shown.flatMap(iteration => [
																	<IterationHeader
																		key={`iteration-${iteration.index}`}
																		iteration={iteration}
																		isCollapsed={collapsedIterations.has(iteration.index)}
																		onToggleCollapse={() => toggleIterationCollapse(iteration.index)}
																	/>,
																	...(collapsedIterations.has(iteration.index)
																		? []
																		: iteration.stories.length > 0
																			? iteration.stories.map(columnCard)
																			: [
																					<div
																						key={`empty-${iteration.index}`}
																						className='px-3 py-2 text-xs text-slate-500 italic'
																					>
																						No stories
																					</div>,
																				]),
																]),
																<ShowMore
																	key='show-more'
																	hidden={shownIterations.hidden}
																	onShowMore={() => setBacklogLimit(n => n + LIST_WINDOW)}
																/>,
																...shownIterations.kept.map(columnCard),
															]
														: !projectIsEmpty && <div className='p-4 text-center text-sm text-slate-500'>Nothing planned</div>}
												</DroppableColumn>
											</div>
										</div>

										{/* Icebox Column */}
										<div
											className={`flex-1 min-w-0 flex flex-col bg-slate-900/30 ${
												mobileTab === 'icebox' ? 'flex' : 'hidden sm:flex'
											}`}
										>
											<div className='flex h-11 shrink-0 items-center gap-2 px-3 border-b border-slate-700 bg-slate-900'>
												<span className='hidden sm:inline text-sm font-semibold text-slate-200'>Icebox</span>
												<span className='hidden sm:inline text-xs text-slate-500'>{optimisticIceboxStories.length}</span>
											</div>
											{!readOnly && (
												<AddStoryRow column='icebox' autoFocus={projectIsEmpty} onAdded={handleAdded} onDetails={openDetails} />
											)}

											<div className='flex-1 overflow-y-auto'>
												<DroppableColumn id='icebox-column' stories={shownIceboxStories}>
													{iceboxCards}
													{projectIsEmpty ? (
														<Link
															to='/profile#api-keys'
															className='mx-3 my-4 inline-block text-xs text-slate-400 underline decoration-slate-700 underline-offset-4 transition-colors hover:text-slate-200 hover:decoration-slate-400'
														>
															Connect an agent
														</Link>
													) : (
														optimisticIceboxStories.length === 0 && (
															<div className='p-4 text-center text-sm text-slate-500'>Nothing in the Icebox</div>
														)
													)}
												</DroppableColumn>
											</div>
										</div>
									</>
								)}

								{/* Standalone Icebox View (from sidebar) */}
								{activeView === 'icebox' && (
									<div className='flex-1 flex flex-col bg-slate-900/30 overflow-hidden'>
										<div className='flex items-center gap-2 px-3 py-2 border-b border-slate-700 bg-slate-900'>
											<span className='text-sm font-semibold text-slate-200'>Icebox</span>
											<span className='text-xs text-slate-500'>{optimisticIceboxStories.length}</span>
										</div>
										{!readOnly && <AddStoryRow column='icebox' onAdded={handleAdded} onDetails={openDetails} />}

										<div className='flex-1 overflow-y-auto'>
											{openClosed && columnCard(openClosed)}
											<DroppableColumn id='icebox-column' stories={shownIceboxStories}>
												{iceboxCards}
												{optimisticIceboxStories.length === 0 && (
													<div className='p-4 text-center text-sm text-slate-500'>Nothing in the Icebox</div>
												)}
											</DroppableColumn>
										</div>
									</div>
								)}

								{activeView === 'mine' && myWork && (
									<div className='flex-1 flex flex-col bg-slate-900/30 overflow-hidden'>
										<div className='flex items-center gap-2 px-3 py-2 border-b border-slate-700 bg-slate-900'>
											<h2 className='text-sm font-semibold text-slate-200'>My work</h2>
											<span className='text-xs text-slate-500'>{myWorkCount(myWork)}</span>
										</div>
										<div className='flex-1 overflow-y-auto'>
											<MyWorkView
												groups={myWork}
												renderStory={story => (
													<StoryCard
														key={story.id}
														story={story}
														isSelected={selectedStories.has(story.id)}
														onSelect={handleSelectStory}
														onExpand={openOnBoard}
														allLabels={labels}
														projectedDate={projected.get(story.id)}
														isOptimistic={pendingTransitions.some(p => p.storyId === story.id)}
													/>
												)}
											/>
										</div>
									</div>
								)}

								{activeView === 'epics' && (
									<EpicsView
										epics={epics}
										projections={epicDates}
										openId={openEpicId}
										onOpen={openEpic}
										current={optimisticCurrentStories}
										icebox={optimisticIceboxStories}
										accepted={epicDone}
										acceptedLoaded={epicAccepted?.epicId === openEpicId}
										onDragging={setDraggingEpic}
										closedStory={openClosed && columnCard(openClosed)}
										renderStory={story => (
											<div key={story.id} ref={getStoryRef(story.id)} data-story-number={story.number} className={UNDER_HEADER}>
												<StoryCard
													story={story}
													onPlan={handlePlan}
													isSelected={selectedStories.has(story.id)}
													onSelect={handleSelectStory}
													isExpanded={expandedStoryNumber === story.number}
													onExpand={handleExpandStory}
													allLabels={labels}
													isOptimistic={pendingTransitions.some(p => p.storyId === story.id)}
													projectedDate={projected.get(story.id)}
													draggable={false}
												/>
											</div>
										)}
									/>
								)}

								{/* Done Column */}
								{activeView === 'done' && (
									<div className='flex-1 flex flex-col bg-slate-900/30 overflow-hidden'>
										<div className='flex items-center gap-2 px-3 py-2 border-b border-slate-700 bg-slate-900'>
											<span className='text-sm font-semibold text-slate-200'>Done</span>
											<span className='text-xs text-slate-500'>{stats.doneCount}</span>
										</div>

										{/* Pulses with this iteration's accepts until ?view=done brings the rest */}
										<div
											className={`flex-1 overflow-y-auto ${loadedDoneStories === null ? 'animate-pulse' : ''}`}
											aria-busy={loadedDoneStories === null}
										>
											<DroppableColumn id='done-column' stories={shownDoneStories}>
												<DoneView
													stories={shownDoneStories}
													calendar={project.calendar}
													from={doneWindow?.from ?? null}
													partialPoints={doneWindow?.points ?? {}}
													showMore={
														doneWindow && (
															<ShowMore
																hidden={doneWindow.hidden}
																loading={navigation.state === 'loading'}
																// From what is loaded: whole iterations often hold more than the limit asked for
																onShowMore={
																	doneWindow.limit < DONE_LIMIT_MAX
																		? () => boardUrl.showDone((loadedDoneStories?.length ?? 0) + LIST_WINDOW)
																		: null
																}
															/>
														)
													}
													renderStory={story => (
														<div
															key={story.id}
															ref={getStoryRef(story.id)}
															data-story-number={story.number}
															className={UNDER_HEADER}
														>
															<StoryCard
																story={story}
																isSelected={selectedStories.has(story.id)}
																onSelect={handleSelectStory}
																isExpanded={expandedStoryNumber === story.number}
																onExpand={handleExpandStory}
																allLabels={labels}
															/>
														</div>
													)}
												/>
												{loadedDoneStories !== null && loadedDoneStories.length === 0 && (
													<div className='p-4 text-center text-sm text-slate-500'>No completed stories</div>
												)}
											</DroppableColumn>
										</div>
									</div>
								)}
							</div>
						</div>

						{!readOnly && (
							<AddStoryDialog
								destination={addStoryTo?.column ?? null}
								initialTitle={addStoryTo?.title}
								onClose={() => setAddStoryTo(null)}
								onCloseAutoFocus={focusBehindDialog}
								onAdded={(column, story, saved) => {
									addStoryTo?.clear?.()
									handleAdded(column, story, saved)
								}}
							/>
						)}
						<div aria-live='polite' className='sr-only'>
							{moveNote}
						</div>
					</div>
					<ProjectsOpening />

					{/* Drag Overlay - shows dragged item */}
					{/* Outside the board's own element, so it needs the board's font again */}
					<DragOverlay dropAnimation={null} className="font-['JetBrains_Mono',_'SF_Mono',_'Fira_Code',_monospace]">
						{activeStory && (
							<StoryCard story={activeStory} allLabels={labels} projectedDate={projected.get(activeStory.id)} isDragOverlay />
						)}
					</DragOverlay>

					{/* Velocity View Modal */}
					<VelocityView
						board={board}
						measured={project.measured ?? false}
						averageVelocity={project.computedVelocity}
						velocityWindow={project.velocityWindow}
						targetVelocity={velocity}
						currentIteration={iterations.find(iteration => iteration.isCurrent)}
						acceptedStories={optimisticAcceptedStories}
						calendar={project.calendar}
						open={showVelocityView}
						onOpenChange={setShowVelocityView}
					/>

					<ShortcutsDialog open={showShortcuts} onOpenChange={setShowShortcuts} onCloseAutoFocus={focusBehindDialog} />
					<SearchHelpDialog open={showSearchHelp} onOpenChange={setShowSearchHelp} />

					{access === 'owner' && (
						<ShareDialog open={showShareDialog} onOpenChange={setShowShareDialog} isPublic={project.isPublic} url={project.url} />
					)}
				</DndContext>
			</BoardDataProvider>
		</BoardViewerProvider>
	)
}
