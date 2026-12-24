import { beforeEach, describe, expect, it, vi } from 'vitest'
import { toast } from '~/hooks/use-toast'
import { holdSaves, onBoardAnswer, onBoardDoubt, runBoardAction, savesSettled } from './board-action'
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

	it('says when nothing is on its way any more, after the listeners have heard, failures included', async () => {
		const order: string[] = []
		const stop = onBoardAnswer(() => order.push('heard'))
		await savesSettled()
		let answer = () => {}
		const slow = runBoardAction(request('transition'), () => new Promise(resolve => (answer = () => resolve({}))))
		const failing = runBoardAction(request('update'), () => Promise.reject(new TypeError('Failed to fetch')))
		const settled = savesSettled().then(() => order.push('settled'))
		await failing
		expect(order).toEqual([])
		answer()
		await Promise.all([slow, settled])
		stop()
		expect(order).toEqual(['heard', 'settled'])
	})

	it('counts a save that waits its turn, until it is let go, once', async () => {
		const settled = vi.fn()
		const [release, releaseOther] = [holdSaves(), holdSaves()]
		void savesSettled().then(settled)
		await runBoardAction(request('reorder'), async () => ({ success: true }))
		release()
		release()
		await new Promise(resolve => setTimeout(resolve))
		expect(settled).not.toHaveBeenCalled()
		releaseOther()
		await vi.waitFor(() => expect(settled).toHaveBeenCalledOnce())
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

	it('says which saves may have landed unheard: cancelled, unanswered or failed halfway, not refused ones', async () => {
		const doubted = vi.fn()
		const stop = onBoardDoubt(doubted)
		const controller = new AbortController()
		const cancelled = runBoardAction(
			request('transition', controller.signal),
			() =>
				new Promise((_, reject) =>
					controller.signal.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError'))),
				),
		)
		controller.abort()
		await expect(cancelled).rejects.toThrow('Aborted')
		await runBoardAction(request('reorder'), () => Promise.reject(new TypeError('Failed to fetch')))
		await runBoardAction(request('close'), async () => ({ error: 'no database', unsure: true }))
		await runBoardAction(request('reopen'), async () => ({ error: 'Story not found' }))
		await runBoardAction(request('revert'), async () => ({ success: true }))
		stop()
		expect(doubted.mock.calls).toEqual([[{ type: 'transition' }], [{ type: 'reorder' }], [{ type: 'close' }]])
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
