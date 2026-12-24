import { useCallback, useEffect, useMemo, useRef, useSyncExternalStore } from 'react'
import { useSubmit } from 'react-router'
import { z } from 'zod'
import { onBoardAnswer, onBoardDoubt, savesSettled } from '~/utils/board-action'
import { jsonToFormData } from '~/utils/deserialise'
import { UndoStepSchema, type UndoStep } from '~/utils/undo'
import { UndoList, type UndoAnswer, type UndoState } from './undo-list'

const Changed = z.object({ undo: UndoStepSchema })
const Asked = z.object({ type: z.literal('undo'), moveId: z.string() })
const Undone = z.object({ refused: z.string().nullable() })
/** Every save that can change a story's state or place. */
const Changing = z.union([
	z.object({ type: z.enum(['transition', 'reorder', 'close', 'reopen', 'revert']) }),
	z.object({ type: z.literal('update'), state: z.string() }),
])

interface UndoEvents {
	/** A change may have landed without this tab hearing, so none before it is the newest any more */
	onDoubt: () => void
	/** This tab changed a story's state or place, and the server has it */
	onChange: (step: UndoStep) => void
	/** Undone on the server, before the board that shows it has loaded */
	onUndone: (step: UndoStep) => void
	/** Nothing was undone, for this reason; a failure to reach the server has said so already */
	onRefused: (step: UndoStep, reason: string) => void
}

export interface Undo extends UndoState {
	/** Undoes the newest change, or one by its id; does nothing when there is none */
	undo: (id?: string) => void
}

/** This tab's own changes of a story's state or place on this board, and undoing them. Forgotten when the board is left. */
export function useUndo(projectId: string, events: UndoEvents): Undo {
	const submit = useSubmit()
	const latest = useRef({ submit, events })
	useEffect(() => {
		latest.current = { submit, events }
	})
	const sent = useRef<{ step: UndoStep; answered: (answer: UndoAnswer) => void } | null>(null)
	const list = useMemo(
		() =>
			new UndoList({
				settled: savesSettled,
				send: step =>
					new Promise(resolve => {
						sent.current = { step, answered: resolve }
						const noAnswer = () => resolve(undefined)
						latest.current
							.submit(jsonToFormData({ type: 'undo', storyId: step.storyId, moveId: step.id }), {
								method: 'POST',
								action: `/tracker/${projectId}`,
								navigate: false,
								fetcherKey: `undo-${step.id}`,
							})
							.then(noAnswer, noAnswer)
					}),
			}),
		[projectId],
	)
	useEffect(
		() =>
			onBoardAnswer((json, answer) => {
				const asked = Asked.safeParse(json)
				if (asked.success) {
					const undoing = sent.current
					const result = Undone.safeParse(answer)
					if (undoing?.step.id !== asked.data.moveId || !result.success) return
					const { refused } = result.data
					undoing.answered(refused)
					// Asked on a board that has been left since
					if (undoing.step.projectId !== projectId) return
					if (refused === null) latest.current.events.onUndone(undoing.step)
					else latest.current.events.onRefused(undoing.step, refused)
					return
				}
				const step = Changed.safeParse(answer).data?.undo
				if (step?.projectId !== projectId) return
				list.add(step)
				latest.current.events.onChange(step)
			}),
		[list, projectId],
	)
	useEffect(
		() =>
			onBoardDoubt(json => {
				if (!Changing.safeParse(json).success) return
				list.doubt()
				latest.current.events.onDoubt()
			}),
		[list],
	)
	const state = useSyncExternalStore(list.subscribe, list.read, list.read)
	const undo = useCallback((id?: string) => void list.undo(id), [list])
	return { ...state, undo }
}
