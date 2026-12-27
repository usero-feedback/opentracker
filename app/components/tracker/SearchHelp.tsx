import { Fragment } from 'react'
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '~/components/ui/dialog'
import { useBoardViewer } from './BoardAccess'

interface Example {
	type: string
	finds: string
	teamOnly?: boolean
}

const ALL: readonly Example[] = [
	{ type: 'card "past due"', finds: 'Both, anywhere in a story or its comments' },
	{ type: '-card', finds: 'Without it. Works on everything here' },
	{ type: '(card OR cash) tax', finds: 'Either of the first two, with the third' },
	{ type: 'label:billing', finds: 'A label. epic: and name: work the same way' },
	{ type: 'state:started,finished', finds: 'In either state' },
	{ type: 'type:bug', finds: 'Also feature, chore and release' },
	{ type: 'mywork:', finds: 'What you own and still have to do. mywork:sam for Sam', teamOnly: true },
	{ type: 'owner:me', finds: 'An owner. requester: for who asked', teamOnly: true },
	{ type: 'is:blocked', finds: 'Blocked stories' },
	{ type: 'no:owner', finds: 'Without an owner. Also label, epic or comment' },
	{ type: 'id:12,187000109', finds: 'Numbers here or old Pivotal ids' },
	{ type: 'includedone:true', finds: 'Accepted stories too' },
	{ type: 'state:closed', finds: 'Closed stories' },
]

/** label:billing, or label:"past due" when the name needs quotes. */
const labelSearch = (name: string) => `label:${/[\s()"]/.test(name) ? `"${name.replaceAll('"', '')}"` : name}`

/** A few searches that work on this board. */
export const searchExamples = (labels: readonly { name: string }[], onTeam: boolean): Example[] => [
	onTeam ? { type: 'mywork:', finds: 'Yours to do' } : { type: 'state:started', finds: 'Under way' },
	...labels.slice(0, 1).map(({ name }) => ({ type: labelSearch(name), finds: 'By label' })),
	{ type: 'type:bug', finds: 'Bugs' },
	{ type: 'is:blocked', finds: 'Blocked' },
]

/** They show under a phone's empty box; the rest are one step away. */
export function SearchExamples({
	labels,
	onPick,
	onAll,
}: {
	labels: readonly { name: string }[]
	onPick: (search: string) => void
	onAll: () => void
}) {
	const { onTeam } = useBoardViewer()
	const examples = searchExamples(labels, onTeam)
	const row =
		'flex w-full items-baseline justify-between gap-4 rounded px-2.5 py-2 text-left text-xs transition-colors hover:bg-slate-700 focus-visible:bg-slate-700 focus-visible:outline-none'
	return (
		<div
			// Keeps the focus in the box, so a click here doesn't close this first
			onMouseDown={e => e.preventDefault()}
			className='absolute left-3 right-3 top-full z-30 mt-1 rounded-md border border-slate-600 bg-slate-800 p-1 shadow-xl shadow-slate-950/60 sm:right-auto sm:w-full sm:max-w-sm'
		>
			<ul aria-label='Example searches'>
				{examples.map(({ type, finds }) => (
					<li key={type}>
						<button type='button' onClick={() => onPick(type)} className={row}>
							<span className='min-w-0 truncate text-slate-100'>{type}</span>
							<span className='shrink-0 text-slate-400'>{finds}</span>
						</button>
					</li>
				))}
			</ul>
			<button
				type='button'
				onClick={onAll}
				className={`${row} mt-1 border-t border-slate-700 text-slate-400 hover:text-slate-100`}
			>
				All searches
			</button>
		</div>
	)
}

export function SearchHelpDialog({
	open,
	onOpenChange,
	onCloseAutoFocus,
}: {
	open: boolean
	onOpenChange: (open: boolean) => void
	onCloseAutoFocus: (event: Event) => void
}) {
	const { onTeam } = useBoardViewer()
	return (
		<Dialog open={open} onOpenChange={onOpenChange}>
			<DialogContent
				aria-describedby={undefined}
				onCloseAutoFocus={onCloseAutoFocus}
				className='max-h-[calc(100dvh-2rem)] w-[calc(100%-2rem)] max-w-lg overflow-y-auto bg-slate-900 border-slate-700 text-slate-200 font-["JetBrains_Mono",_"SF_Mono",_monospace]'
			>
				<DialogHeader className='text-left'>
					<DialogTitle className='text-base text-slate-100'>Search</DialogTitle>
				</DialogHeader>
				<dl className='grid gap-x-5 gap-y-0.5 text-xs leading-relaxed sm:grid-cols-[auto_1fr] sm:gap-y-2.5'>
					{ALL.filter(s => onTeam || !s.teamOnly).map(s => (
						<Fragment key={s.type}>
							<dt className='text-slate-100'>{s.type}</dt>
							<dd className='mb-2.5 text-slate-400 sm:mb-0'>{s.finds}</dd>
						</Fragment>
					))}
				</dl>
			</DialogContent>
		</Dialog>
	)
}
