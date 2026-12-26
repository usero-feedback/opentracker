import { Component, type RefObject } from 'react'
import { scrollerOf } from './HoldTyping'

interface HoldViewProps {
	/** What may grow or shrink */
	above: RefObject<HTMLElement | null>
}

type Held = { el: Element; scroller: Element; top: number } | null

/**
 * Keeps the stories someone has scrolled on to where they are when something above them changes size. Chrome and Firefox do
 * it by themselves; Safari lets the list jump.
 */
// A class for the same reason as HoldTyping
export class HoldView extends Component<HoldViewProps, object, Held> {
	getSnapshotBeforeUpdate(): Held {
		const above = this.props.above.current
		if (!above || CSS.supports('overflow-anchor', 'auto')) return null
		const scroller = scrollerOf(above)
		if (!scroller) return null
		const view = scroller.getBoundingClientRect()
		// Hidden under the results page, where nothing has a place to keep
		if (view.height === 0) return null
		// Still in view, it is what they are reading
		if (above.getBoundingClientRect().bottom > view.top) return null
		const el = [...scroller.querySelectorAll('[data-card]')].find(card => card.getBoundingClientRect().top >= view.top)
		return el ? { el, scroller, top: el.getBoundingClientRect().top } : null
	}

	componentDidUpdate(_props: HoldViewProps, _state: unknown, held: Held): void {
		if (held?.el.isConnected) held.scroller.scrollTop += held.el.getBoundingClientRect().top - held.top
	}

	render() {
		return null
	}
}
