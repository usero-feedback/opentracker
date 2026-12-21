import { Fragment } from 'react'
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '~/components/ui/dialog'
import { useBoardViewer } from './BoardAccess'

const shortcuts = (mod: string): ReadonlyArray<{ keys: string[]; label: string; changesBoard?: boolean }> => [
	{ keys: ['a'], label: 'Add a story', changesBoard: true },
	{ keys: ['/'], label: 'Search' },
	{ keys: ['Space'], label: 'Pick up a story and move it with the arrows', changesBoard: true },
	{ keys: ['Esc'], label: 'Close the open story or search' },
	{ keys: [mod, 'Enter'], label: 'Save a new story or comment', changesBoard: true },
	{ keys: ['?'], label: 'Show these shortcuts' },
]

const searches: ReadonlyArray<{ type: string; finds: string; teamOnly?: boolean }> = [
	{ type: 'card "past due"', finds: 'Both, in titles, descriptions and comments' },
	{ type: '-card', finds: 'Without it; works on everything here' },
	{ type: 'label:billing', finds: 'A label; epic: and name: work the same way' },
	{ type: 'state:started,finished', finds: 'In either state' },
	{ type: 'type:bug', finds: 'feature, bug, chore or release' },
	{ type: 'mywork:', finds: 'Your unfinished stories; mywork:sam for theirs', teamOnly: true },
	{ type: 'owner:me', finds: 'An owner; requester: for who asked', teamOnly: true },
	{ type: 'id:12,187000109', finds: 'Numbers here or old Pivotal ids' },
	{ type: 'is:blocked', finds: 'Blocked stories' },
	{ type: 'no:owner', finds: 'Without one; also label, epic, comment. has: for with' },
	{ type: 'includedone:true', finds: 'Finished stories too' },
	{ type: '(a OR b) c', finds: 'Either of the first two, with the third' },
]

export function Kbd({ children }: { children: string }) {
	return (
		<kbd className='inline-flex h-6 min-w-6 items-center justify-center rounded border border-slate-600 border-b-2 bg-slate-800 px-1.5 font-[inherit] text-xs text-slate-200'>
			{children}
		</kbd>
	)
}

export function ShortcutsDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
	const { readOnly, onTeam } = useBoardViewer()
	// Only rendered while open, so always in the browser
	const mod = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.userAgent) ? '⌘' : 'Ctrl'
	const list = shortcuts(mod).filter(s => !readOnly || !s.changesBoard)
	return (
		<Dialog open={open} onOpenChange={onOpenChange}>
			<DialogContent
				aria-describedby={undefined}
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
				<h3 className='mt-2 text-base font-semibold text-slate-100'>Search</h3>
				<dl className='grid gap-x-4 gap-y-1 text-xs sm:grid-cols-[auto_1fr] sm:gap-y-2.5'>
					{searches
						.filter(s => onTeam || !s.teamOnly)
						.map(s => (
							<Fragment key={s.type}>
								<dt className='text-slate-200'>{s.type}</dt>
								<dd className='mb-2 text-slate-400 sm:mb-0'>{s.finds}</dd>
							</Fragment>
						))}
				</dl>
			</DialogContent>
		</Dialog>
	)
}
