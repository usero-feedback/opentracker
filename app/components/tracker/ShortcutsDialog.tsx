import { Fragment } from 'react'
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '~/components/ui/dialog'
import { useBoardViewer } from './BoardAccess'

const shortcuts = (mod: string): ReadonlyArray<{ keys: string[]; label: string; changesBoard?: boolean }> => [
	{ keys: ['a'], label: 'Add a story', changesBoard: true },
	{ keys: ['/'], label: 'Search' },
	{ keys: ['Space'], label: 'Pick up a story and move it with the arrows', changesBoard: true },
	{ keys: [mod, 'Z'], label: 'Undo your last move or change of state', changesBoard: true },
	{ keys: ['Esc'], label: 'Collapse the open story, or leave the search' },
	{ keys: [mod, 'Enter'], label: 'Save a new story or comment', changesBoard: true },
	{ keys: ['?'], label: 'Show these shortcuts' },
]

export function Kbd({ children }: { children: string }) {
	return (
		<kbd className='inline-flex h-6 min-w-6 items-center justify-center rounded border border-slate-600 border-b-2 bg-slate-800 px-1.5 font-[inherit] text-xs text-slate-200'>
			{children}
		</kbd>
	)
}

export function ShortcutsDialog({
	open,
	onOpenChange,
	onCloseAutoFocus,
}: {
	open: boolean
	onOpenChange: (open: boolean) => void
	onCloseAutoFocus: (event: Event) => void
}) {
	const { readOnly } = useBoardViewer()
	// Only rendered while open, so always in the browser
	const mod = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.userAgent) ? '⌘' : 'Ctrl'
	const list = shortcuts(mod).filter(s => !readOnly || !s.changesBoard)
	return (
		<Dialog open={open} onOpenChange={onOpenChange}>
			<DialogContent
				aria-describedby={undefined}
				onCloseAutoFocus={onCloseAutoFocus}
				className='max-h-[calc(100dvh-2rem)] w-[calc(100%-2rem)] max-w-md overflow-y-auto bg-slate-900 border-slate-700 text-slate-200 font-["JetBrains_Mono",_"SF_Mono",_monospace]'
			>
				<DialogHeader className='text-left'>
					<DialogTitle className='text-base text-slate-100'>Keyboard shortcuts</DialogTitle>
				</DialogHeader>
				<dl className='grid grid-cols-[auto_1fr] items-center gap-x-4 gap-y-3 text-sm'>
					{list.map(s => (
						<Fragment key={s.label}>
							<dt className='flex items-center gap-1'>
								{s.keys.map(key => (
									<Kbd key={key}>{key}</Kbd>
								))}
							</dt>
							<dd className='text-slate-300'>{s.label}</dd>
						</Fragment>
					))}
				</dl>
			</DialogContent>
		</Dialog>
	)
}
