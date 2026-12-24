import { useState } from 'react'
import { ToastAction } from '~/components/ui/toast'
import { cn } from '~/lib/utils'
import { isApple } from '~/utils/shortcut-keys'

/** Longer than other messages, as it asks for a decision; it also waits while hovered or focused. */
export const UNDO_MESSAGE_MS = 10_000

const button =
	'h-11 px-4 text-sm font-medium transition-colors focus:ring-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-400 sm:h-9 sm:px-3'

export function StoryLine({ children }: { children: string }) {
	return <span className='line-clamp-2 text-slate-300 wrap-anywhere'>{children}</span>
}

/** Undo comes last, so it is in the same place in every message. */
export function UndoButton({ number, isNewest, onUndo }: { number: number; isNewest: boolean; onUndo: () => void }) {
	const [asked, setAsked] = useState(false)
	const apple = isApple()
	return (
		<ToastAction
			// Read out with the message, so nobody has to reach the button in time
			altText={isNewest ? `Press ${apple ? 'Command' : 'Control'} Z to undo.` : `Undo TR-${number}`}
			aria-keyshortcuts={isNewest ? (apple ? 'Meta+Z' : 'Control+Z') : undefined}
			aria-disabled={asked}
			onClick={e => {
				// Stays until the board has the story back, and the answer takes its place
				e.preventDefault()
				if (asked) return
				setAsked(true)
				onUndo()
			}}
			className={cn(button, 'border-slate-500 text-slate-100 hover:border-slate-400 hover:bg-slate-700 aria-disabled:opacity-50')}
		>
			Undo
			{isNewest && (
				<kbd aria-hidden className='ml-2 hidden font-[inherit] text-xs font-normal text-slate-400 pointer-fine:inline'>
					{apple ? '⌘Z' : 'Ctrl+Z'}
				</kbd>
			)}
		</ToastAction>
	)
}

export function ViewButton({ number, onView }: { number: number; onView: () => void }) {
	return (
		<ToastAction
			altText={`View TR-${number}`}
			onClick={onView}
			className={cn(button, 'border-transparent text-blue-300 hover:bg-slate-700 hover:text-blue-200')}
		>
			View
		</ToastAction>
	)
}
