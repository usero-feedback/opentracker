import { UNDO_MAX, type UndoStep } from '~/utils/undo'

/** null: undone. Text: the server's reason for not doing it. undefined: it never answered, or failed. */
export type UndoAnswer = string | null | undefined

export interface UndoState {
	/** What can be undone, newest first */
	steps: readonly UndoStep[]
	/** The one being undone now */
	pending: UndoStep | null
	/** The last one the server refused, until something else is done or undone */
	refused: { step: UndoStep; reason: string } | null
}

interface UndoListOptions {
	send: (step: UndoStep) => Promise<UndoAnswer>
	/** Resolves once no save is on its way, as the newest change may not have its answer yet */
	settled: () => Promise<void>
}

/** What this tab can undo on one board, and the undoing: one at a time, in the order asked. */
export class UndoList {
	private state: UndoState = { steps: [], pending: null, refused: null }
	private readonly listeners = new Set<() => void>()
	private queue: Promise<void> = Promise.resolve()
	// Raised when one fails, which drops the presses waiting behind it
	private round = 0

	constructor(private readonly options: UndoListOptions) {}

	readonly subscribe = (listener: () => void): (() => void) => {
		this.listeners.add(listener)
		return () => void this.listeners.delete(listener)
	}

	readonly read = (): UndoState => this.state

	add(step: UndoStep): void {
		this.set({ steps: [step, ...this.state.steps].slice(0, UNDO_MAX), refused: null })
	}

	/** Undoes the newest change, or the one with this id if it is still in the list. */
	undo(id?: string): Promise<void> {
		const { round } = this
		this.queue = this.queue.then(() => (round === this.round ? this.run(id) : undefined))
		return this.queue
	}

	private async run(id: string | undefined): Promise<void> {
		await this.options.settled()
		const { steps } = this.state
		const step = id === undefined ? steps.at(0) : steps.find(s => s.id === id)
		if (!step) return
		this.set({ pending: step, refused: null })
		const answer = await this.options.send(step).catch(() => undefined)
		if (answer !== null) this.round++
		const at = this.state.steps.findIndex(s => s.id === step.id)
		// Refused, the story has moved on, so what was done to it earlier can't be undone either
		const isStuck = (s: UndoStep, i: number) => typeof answer === 'string' && s.storyId === step.storyId && i >= at
		this.set({
			steps: this.state.steps.filter((s, i) => !(answer === null && i === at) && !isStuck(s, i)),
			pending: null,
			refused: typeof answer === 'string' ? { step, reason: answer } : null,
		})
	}

	private set(next: Partial<UndoState>): void {
		this.state = { ...this.state, ...next }
		for (const listener of this.listeners) listener()
	}
}
