import { Fragment, useId } from 'react'
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '~/components/ui/dialog'
import { setSingleKeys, useSingleKeys } from '~/hooks/use-single-keys'
import { cn } from '~/lib/utils'
import { commandKey } from '~/utils/platform'
import { useBoardViewer } from './BoardAccess'

/** `only` is a key pressed by itself, which the switch turns off. */
type Key = string | { only: string }

interface Shortcut {
	keys: Key[]
	/** Another way to the same thing */
	or?: Key[]
	label: string
	changesBoard?: boolean
}

const ANYWHERE = (mod: string, readOnly: boolean): Shortcut[] => [
	{ keys: [{ only: 'j' }, { only: 'k' }], label: 'Next, previous story' },
	{ keys: [{ only: '/' }], or: [mod, 'K'], label: readOnly ? 'Search' : 'Search and actions' },
	{ keys: [{ only: 'a' }], label: 'Add a story', changesBoard: true },
	{ keys: [mod, 'Enter'], label: 'Save a story or comment', changesBoard: true },
	{ keys: ['Esc'], label: 'Close' },
	{ keys: [{ only: '?' }], label: 'These shortcuts' },
]

const ON_A_STORY = (mod: string, points: readonly number[]): Shortcut[] => [
	{ keys: ['←', '↑', '↓', '→'], label: 'Go to another' },
	{ keys: ['Enter'], label: 'Open or close' },
	{ keys: [{ only: 's' }, { only: 'f' }, { only: 'd' }], label: 'Start, finish, deliver', changesBoard: true },
	{ keys: [{ only: 'Shift' }, { only: 'a' }], label: 'Accept', changesBoard: true },
	{ keys: [{ only: 'r' }], label: 'Reject', changesBoard: true },
	{ keys: points.map(p => ({ only: String(p) })), label: 'Estimate', changesBoard: true },
	{ keys: [{ only: 'p' }], label: 'To backlog', changesBoard: true },
	{ keys: ['Space'], label: 'Pick up, arrows to move', changesBoard: true },
	{ keys: [mod, 'C'], label: 'Copy its number' },
]

export function Kbd({ isOff, children }: { isOff?: boolean; children: string }) {
	return (
		<kbd
			className={cn(
				'inline-flex h-6 min-w-6 items-center justify-center rounded border border-slate-600 border-b-2 bg-slate-800 px-1.5 font-[inherit] text-xs text-slate-200',
				isOff && 'opacity-40',
			)}
		>
			{children}
		</kbd>
	)
}

function Keys({ keys, singleKeys }: { keys: readonly Key[]; singleKeys: boolean }) {
	return keys.map(key =>
		typeof key === 'string' ? (
			<Kbd key={key}>{key}</Kbd>
		) : (
			<Kbd key={key.only} isOff={!singleKeys}>
				{key.only}
			</Kbd>
		),
	)
}

function Shortcuts({ title, list, singleKeys }: { title: string; list: Shortcut[]; singleKeys: boolean }) {
	return (
		<section>
			<h3 className='mb-3 text-xs text-slate-400'>{title}</h3>
			<dl className='grid grid-cols-[9.25rem_1fr] items-center gap-3 text-xs'>
				{list.map(({ keys, or, label }) => (
					<Fragment key={label}>
						<dt className='flex items-center gap-1'>
							<Keys keys={keys} singleKeys={singleKeys} />
							{or && (
								<>
									<span className='px-0.5 text-slate-500'>or</span>
									<Keys keys={or} singleKeys={singleKeys} />
								</>
							)}
						</dt>
						<dd className='text-slate-300'>{label}</dd>
					</Fragment>
				))}
			</dl>
		</section>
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
	const { readOnly, pointValues } = useBoardViewer()
	const singleKeys = useSingleKeys()
	const switchLabel = useId()
	const mod = commandKey()
	const allowed = (list: Shortcut[]) => list.filter(s => !readOnly || !s.changesBoard)
	return (
		<Dialog open={open} onOpenChange={onOpenChange}>
			<DialogContent
				aria-describedby={undefined}
				// Not on the switch, where a stray Enter would turn the keys off
				onOpenAutoFocus={e => {
					e.preventDefault()
					if (e.currentTarget instanceof HTMLElement) e.currentTarget.focus()
				}}
				onCloseAutoFocus={onCloseAutoFocus}
				className='max-h-[calc(100dvh-2rem)] w-[calc(100%-2rem)] max-w-3xl gap-6 overflow-y-auto bg-slate-900 border-slate-700 text-slate-200 font-["JetBrains_Mono",_"SF_Mono",_monospace] focus:outline-none'
			>
				<DialogHeader className='text-left'>
					<DialogTitle className='text-base text-slate-100'>Keyboard shortcuts</DialogTitle>
				</DialogHeader>
				<div className='grid gap-x-10 gap-y-6 sm:grid-cols-2'>
					<Shortcuts title='Anywhere' list={allowed(ANYWHERE(mod, readOnly))} singleKeys={singleKeys} />
					<Shortcuts title='On a story' list={allowed(ON_A_STORY(mod, pointValues))} singleKeys={singleKeys} />
				</div>
				<div className='flex items-center justify-between border-t border-slate-700 pt-4 text-xs text-slate-300'>
					<span id={switchLabel}>Single-key shortcuts</span>
					<button
						type='button'
						role='switch'
						aria-checked={singleKeys}
						aria-labelledby={switchLabel}
						onClick={() => setSingleKeys(!singleKeys)}
						className={cn(
							'relative h-5 w-9 rounded-full transition-colors duration-200',
							'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-400 focus-visible:ring-offset-2 focus-visible:ring-offset-slate-900',
							singleKeys ? 'bg-blue-600' : 'bg-slate-700 ring-1 ring-inset ring-field',
						)}
					>
						<span
							className={cn(
								'absolute left-0.5 top-0.5 h-4 w-4 rounded-full bg-white transition-transform duration-200 motion-reduce:transition-none',
								singleKeys && 'translate-x-4',
							)}
						/>
					</button>
				</div>
			</DialogContent>
		</Dialog>
	)
}
