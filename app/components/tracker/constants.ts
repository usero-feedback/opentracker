import { Star, Bug, Settings, Flag } from 'lucide-react'
import type { StoryType, StoryState, Story } from './types'

// Story type configuration with icons and colors
export const storyTypeConfig: Record<StoryType, { icon: typeof Star; color: string; bgColor: string }> = {
	feature: { icon: Star, color: 'text-amber-400', bgColor: 'bg-amber-400' },
	bug: { icon: Bug, color: 'text-red-400', bgColor: 'bg-red-400' },
	chore: { icon: Settings, color: 'text-slate-400', bgColor: 'bg-slate-400' },
	release: { icon: Flag, color: 'text-blue-400', bgColor: 'bg-blue-400' },
}

// Story state configuration with colors for display
export const storyStateConfig: Record<
	StoryState,
	{
		label: string
		bgClass: string
		textClass: string
		borderClass: string
		/** Whole class names, since Tailwind only builds the ones it finds written out */
		dotClass: string
	}
> = {
	unscheduled: {
		label: 'Icebox',
		bgClass: 'bg-slate-700',
		textClass: 'text-slate-300',
		borderClass: 'border-slate-600',
		dotClass: 'bg-slate-700',
	},
	unstarted: {
		label: 'Planned',
		bgClass: 'bg-slate-700',
		textClass: 'text-slate-300',
		borderClass: 'border-slate-600',
		dotClass: 'bg-slate-700',
	},
	started: {
		label: 'Started',
		bgClass: 'bg-blue-600/20',
		textClass: 'text-blue-300',
		borderClass: 'border-blue-500/30',
		dotClass: 'bg-blue-600',
	},
	finished: {
		label: 'Finished',
		bgClass: 'bg-purple-600/20',
		textClass: 'text-purple-300',
		borderClass: 'border-purple-500/30',
		dotClass: 'bg-purple-600',
	},
	delivered: {
		label: 'Delivered',
		bgClass: 'bg-amber-600/20',
		textClass: 'text-amber-300',
		borderClass: 'border-amber-500/30',
		dotClass: 'bg-amber-600',
	},
	accepted: {
		label: 'Accepted',
		bgClass: 'bg-emerald-600/20',
		textClass: 'text-emerald-300',
		borderClass: 'border-emerald-500/30',
		dotClass: 'bg-emerald-600',
	},
	rejected: {
		label: 'Rejected',
		bgClass: 'bg-red-600/20',
		textClass: 'text-red-300',
		borderClass: 'border-red-500/30',
		dotClass: 'bg-red-600',
	},
	closed: {
		label: 'Closed',
		bgClass: 'bg-slate-700',
		textClass: 'text-slate-300',
		borderClass: 'border-slate-600',
		dotClass: 'bg-slate-700',
	},
}

/** How a state looks. One a newer version saved is shown by its own name, since a card that throws takes the whole board with it. */
export function stateLook(state: string): (typeof storyStateConfig)[StoryState] {
	const known: Record<string, (typeof storyStateConfig)[StoryState] | undefined> = storyStateConfig
	return known[state] ?? { ...storyStateConfig.unscheduled, label: state.charAt(0).toUpperCase() + state.slice(1) }
}

// State transition machine - defines valid actions from each state
// Issue #3: Allow unscheduled stories to be started
export const stateTransitions: Record<StoryState, string[]> = {
	unscheduled: ['start'],
	unstarted: ['start'],
	started: ['finish'],
	finished: ['deliver'],
	delivered: ['accept', 'reject'],
	rejected: ['restart'],
	accepted: [],
	closed: [],
}

// Check if a transition is valid
export function canTransition(state: StoryState, action: string): boolean {
	return stateTransitions[state]?.includes(action) ?? false
}

// Get the next action button configuration for a story
// Issue #3: Show Start button for unscheduled stories
export function getStateButton(story: Pick<Story, 'state'>): {
	label: string
	action: string
	key: string
	variant: 'accept' | 'reject' | 'deliver' | 'finish' | 'start' | 'restart'
} | null {
	switch (story.state) {
		case 'unscheduled':
		case 'unstarted':
			return { label: 'Start', action: 'start', key: 's', variant: 'start' }
		case 'started':
			return { label: 'Finish', action: 'finish', key: 'f', variant: 'finish' }
		case 'finished':
			return { label: 'Deliver', action: 'deliver', key: 'd', variant: 'deliver' }
		case 'delivered':
			return null // Shows Accept/Reject buttons instead
		case 'rejected':
			return { label: 'Restart', action: 'restart', key: 's', variant: 'restart' }
		case 'accepted':
		case 'closed':
			return null
	}
}
