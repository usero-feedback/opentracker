// How the board's route is wired in the browser: what each kind of load asks the server for
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { TrackerLoaderData } from '~/components/tracker/types'
import { boardCache } from '~/live/board-cache'
import { fetchChanges } from '~/live/fetch-changes'
import { heardByProject } from '~/live/heard-changes'
import { PATCH_FLAG } from '~/live/patching'
import { clientAction, clientLoader, shouldRevalidate } from '~/routes/tracker.$projectId'
import { jsonToFormData } from '~/utils/deserialise'

vi.mock('@aws-sdk/client-ses', () => ({ SESClient: class {}, SendEmailCommand: class {} }))
vi.mock('~/live/fetch-changes', () => ({ fetchChanges: vi.fn(async () => null) }))

const boardOf = (lastChange: number) =>
	({
		currentStories: [],
		iceboxStories: [],
		acceptedStories: [],
		epics: [],
		linkedStory: null,
		lastChange,
	}) as unknown as TrackerLoaderData

const params = { projectId: 'p1' }
const url = 'http://localhost/tracker/p1'
const serverLoader = vi.fn(async () => boardOf(42))
const load = () =>
	clientLoader({ params, request: new Request(url), serverLoader } as unknown as Parameters<typeof clientLoader>[0])
const save = (serverAction: () => Promise<unknown>) => {
	const request = new Request(url, { method: 'POST', body: jsonToFormData({ type: 'togglePriority', storyId: 'a' }) })
	return clientAction({ params, request, serverAction } as unknown as Parameters<typeof clientAction>[0])
}
const opensEpics = () =>
	shouldRevalidate({
		currentUrl: new URL(url),
		nextUrl: new URL(`${url}?view=epics`),
		nextParams: params,
		defaultShouldRevalidate: true,
	} as unknown as Parameters<typeof shouldRevalidate>[0])

const shown = boardOf(41)
beforeEach(() => {
	vi.clearAllMocks()
	boardCache.show('p1', shown)
})
afterEach(() => {
	vi.unstubAllGlobals()
	boardCache.leave()
	heardByProject.leave('p1')
})

describe('with patching off', () => {
	it('every load is a full one, whatever was heard', async () => {
		heardByProject.of('p1').hear({ n: 42, at: 1, stories: ['a'] }, shown)
		await load()
		expect(serverLoader).toHaveBeenCalledTimes(1)
		expect(fetchChanges).not.toHaveBeenCalled()
		expect(opensEpics()).toBe(false)
	})
})

describe('with patching on', () => {
	beforeEach(() => void vi.stubGlobal(PATCH_FLAG, true))

	it('a change asks what changed first, and after a save of your own everything is loaded', async () => {
		heardByProject.of('p1').hear({ n: 42, at: 1, stories: ['a'] }, shown)
		await load()
		expect(fetchChanges).toHaveBeenCalledTimes(1)

		heardByProject.leave('p1')
		heardByProject.of('p1').hear({ n: 42, at: 1, stories: ['a'] }, shown)
		await save(async () => ({ ok: true }))
		await load()
		expect(fetchChanges).toHaveBeenCalledTimes(1)
		expect(serverLoader).toHaveBeenCalledTimes(2)
	})

	it('a save that failed, or whose answer was lost, still owes everything', async () => {
		vi.spyOn(console, 'error').mockImplementation(() => {})
		expect(heardByProject.of('p1').owedBy(shown)).toBeNull()
		await save(() => Promise.reject(new TypeError('Failed to fetch')))
		expect(heardByProject.of('p1').owedBy(shown)).toBe('everything')
	})

	it('Epics loads the board when it was patched', () => {
		expect(opensEpics()).toBe(false)
		boardCache.show('p1', heardByProject.of('p1').caughtUp(shown, shown, 42))
		expect(opensEpics()).toBe(true)
	})
})
