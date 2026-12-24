import { beforeEach, describe, expect, it, vi } from 'vitest'
import { toast } from '~/hooks/use-toast'
import { onBoardAnswer, onBoardRefusal, runBoardAction } from './board-action'
import { jsonToFormData } from './deserialise'

vi.mock('~/hooks/use-toast', () => ({ toast: vi.fn() }))

const request = (type: string, signal?: AbortSignal) =>
	new Request('http://localhost/tracker/p', { method: 'POST', body: jsonToFormData({ type }), signal })
const shown = () => vi.mocked(toast).mock.calls.map(([props]) => props.description)

beforeEach(() => vi.mocked(toast).mockClear())

describe('runBoardAction', () => {
	it('passes a success through quietly', async () => {
		const result = { success: true }
		expect(await runBoardAction(request('update'), async () => result)).toBe(result)
		expect(shown()).toEqual([])
	})

	it('tells listeners about each save the server took, and not about one it refused or never got', async () => {
		const heard = vi.fn()
		const stop = onBoardAnswer(heard)
		const result = { success: true }
		await runBoardAction(request('close'), async () => result)
		await runBoardAction(request('close'), async () => ({ error: 'Accepted meanwhile' }))
		await runBoardAction(request('close'), () => Promise.reject(new TypeError('Failed to fetch')))
		stop()
		await runBoardAction(request('close'), async () => result)
		expect(heard.mock.calls).toEqual([[{ type: 'close' }, result]])
	})

	it('tells the others about each save it refused or never got, with what the toast says', async () => {
		const heard = vi.fn(() => false)
		const stop = onBoardRefusal(heard)
		await runBoardAction(request('close'), async () => ({ success: true }))
		await runBoardAction(request('close'), async () => ({ error: 'Accepted meanwhile' }))
		await runBoardAction(request('reopen'), () => Promise.reject(new TypeError('Failed to fetch')))
		stop()
		await runBoardAction(request('close'), async () => ({ error: 'Accepted meanwhile' }))
		expect(heard.mock.calls).toEqual([
			[{ type: 'close' }, 'Accepted meanwhile'],
			[{ type: 'reopen' }, 'Not saved'],
		])
		expect(shown()).toEqual(['Accepted meanwhile', 'Not saved', 'Accepted meanwhile'])
	})

	it('leaves a failure to whoever tells the person about it', async () => {
		const stop = onBoardRefusal(() => true)
		await runBoardAction(request('addComment'), async () => ({ error: 'Story not found' }))
		stop()
		expect(shown()).toEqual([])
	})

	it('shows a refusal once and lets the board reload', async () => {
		const refusal = { error: 'That task has changed. Showing the latest version.' }
		const result = await runBoardAction(request('toggleTask'), async () => refusal)
		expect(result).toMatchObject({ data: refusal, init: { status: 200 } })
		expect(shown()).toEqual([refusal.error])
	})

	it('shows a failure to reach the server, without a reload that would fail too', async () => {
		const offline = async () => {
			throw new TypeError('Failed to fetch')
		}
		const result = await runBoardAction(request('reorder'), offline)
		expect(result).toMatchObject({ data: { error: 'Not saved', unsent: true }, init: { status: 503 } })
		expect(shown()).toEqual(['Not saved'])
	})

	it('leaves redirects and cancelled requests to the router', async () => {
		const redirect = new Response(null, { status: 302 })
		await expect(runBoardAction(request('update'), () => Promise.reject(redirect))).rejects.toBe(redirect)
		const controller = new AbortController()
		controller.abort()
		const aborted = new DOMException('Aborted', 'AbortError')
		await expect(runBoardAction(request('update', controller.signal), () => Promise.reject(aborted))).rejects.toBe(aborted)
		expect(shown()).toEqual([])
	})
})
