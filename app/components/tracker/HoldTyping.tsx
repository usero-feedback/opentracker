import { Component } from 'react'

type Held = { field: Element; top: number } | null

export function scrollerOf(el: Element): Element | null {
	for (let at = el.parentElement; at; at = at.parentElement) {
		const { overflowY } = getComputedStyle(at)
		if (overflowY === 'auto' || overflowY === 'scroll') return at
	}
	return null
}

/** Rendered beside something that updates live, keeps the story field being typed in at the same height on screen. */
// A class, because only getSnapshotBeforeUpdate can measure the page before React changes it
export class HoldTyping extends Component<object, object, Held> {
	getSnapshotBeforeUpdate(): Held {
		const field = document.activeElement
		if (!field?.matches('[data-story-number] :is(textarea, input)')) return null
		return { field, top: field.getBoundingClientRect().top }
	}

	componentDidUpdate(_props: unknown, _state: unknown, held: Held): void {
		if (!held?.field.isConnected) return
		const moved = held.field.getBoundingClientRect().top - held.top
		const scroller = moved === 0 ? null : scrollerOf(held.field)
		if (scroller) scroller.scrollTop += moved
	}

	render() {
		return null
	}
}
