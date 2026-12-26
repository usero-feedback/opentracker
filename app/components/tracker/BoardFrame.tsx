import { Menu, Search } from 'lucide-react'
import { useRef } from 'react'
import { Link } from 'react-router'
import { Wordmark } from '~/components/Wordmark'
import { AddStoryRow } from './AddStoryRow'
import { BoardViewerProvider } from './BoardAccess'
import { SearchBox } from './BoardSearch'
import { Sidebar } from './Sidebar'
import { VelocityControl } from './VelocityControl'

export interface OpeningProject {
	id: string
	name: string
	role: 'owner' | 'member' | 'viewer'
	isPublic: boolean
	stats: { stories: number; velocity: number }
}

const nothing = () => {}

// The projects are still under the frame, scrolled as they were
const BACK = { to: '/tracker?list', replace: true, preventScrollReset: true }

// Rows the height of a story card, fading out: how many there will be isn't known yet
function BlankStories() {
	return (
		<div aria-hidden className='[mask-image:linear-gradient(black,transparent)] motion-safe:animate-pulse'>
			<div className='h-[34px] border-y border-slate-600/50 bg-slate-800/90' />
			{Array.from({ length: 9 }, (_, i) => (
				<div key={i} className='h-[45px] border-b border-slate-700/50 bg-slate-800/80' />
			))}
		</div>
	)
}

/** A board with everything the projects page already knows about it, in the places the board itself has them. */
export function BoardFrame({ project }: { project: OpeningProject }) {
	const { name, role, isPublic, stats } = project
	const readOnly = role === 'viewer'
	const isOwner = role === 'owner'
	const isEmpty = !readOnly && stats.stories === 0
	const path = `/tracker/${project.id}`
	const inputRef = useRef<HTMLInputElement>(null)
	const opened = useRef<string | null>(null)
	return (
		<BoardViewerProvider
			value={{ readOnly, signedIn: true, onTeam: true, pointValues: [], estimateBugsAndChores: false, epicLabelIds: new Set() }}
		>
			<div className="h-screen flex bg-slate-950 text-slate-200 overflow-hidden font-['JetBrains_Mono',_'SF_Mono',_'Fira_Code',_monospace]">
				<div className='hidden md:flex'>
					<Sidebar
						opening
						projectName={name}
						activeView='current'
						onViewChange={nothing}
						stats={null}
						isPublic={isPublic}
						onShareClick={isOwner ? nothing : undefined}
						membersHref={`${path}/members`}
						settingsHref={isOwner ? `${path}/settings` : undefined}
						exportPath={readOnly ? undefined : `${path}/export`}
						onShortcutsClick={nothing}
						myWorkCount={readOnly ? undefined : null}
						epicCount={readOnly ? undefined : null}
					/>
				</div>
				<div className='flex-1 flex flex-col overflow-hidden'>
					{/* A phone has no sidebar, so its menu and name are the way back to the projects */}
					<div className='md:hidden relative shrink-0'>
						<div className='flex items-center gap-3 px-3 py-2 border-b border-slate-700 bg-slate-900'>
							<Link {...BACK} className='-my-2 flex min-w-0 flex-1 items-center gap-3 self-stretch active:text-blue-400'>
								<span className='p-1.5'>
									<Menu aria-hidden className='h-5 w-5 text-slate-300' />
								</span>
								{readOnly && <Wordmark className='shrink-0 text-sm' />}
								<span
									className={
										readOnly
											? 'min-w-0 flex-1 truncate text-sm text-slate-400'
											: 'min-w-0 flex-1 truncate text-sm font-semibold text-slate-100'
									}
								>
									{name}
								</span>
							</Link>
							{!isEmpty && (
								<span className='-mr-1 p-2 text-slate-300'>
									<Search className='h-4 w-4' />
								</span>
							)}
						</div>
					</div>
					<div inert className='relative z-30 shrink-0 max-md:hidden'>
						{!isEmpty && (
							<SearchBox
								search={{
									text: '',
									type: nothing,
									submit: nothing,
									lookNow: nothing,
									run: nothing,
									showAll: nothing,
									isSearching: false,
									clear: nothing,
									query: null,
									answer: null,
									previous: null,
									opened,
								}}
								inputRef={inputRef}
								labels={[]}
								open={false}
								onOpenChange={nothing}
								onHelp={nothing}
							/>
						)}
					</div>
					<div className='md:hidden flex border-b border-slate-700 bg-slate-900 text-center text-sm font-medium whitespace-nowrap'>
						<span className='flex-1 border-b-2 border-blue-500 px-2 py-2 text-slate-100'>Current / Backlog</span>
						<span className='flex-1 px-2 py-2 text-slate-400'>Icebox</span>
					</div>
					<div inert className='flex-1 flex gap-2 overflow-hidden'>
						<div className='flex-1 min-w-0 border-r-2 border-slate-700 flex flex-col bg-slate-900/50'>
							<div className='flex h-11 shrink-0 items-center gap-2 px-3 border-b border-slate-700 bg-slate-900'>
								<span className='hidden sm:inline text-sm font-semibold text-slate-200'>Current / Backlog</span>
								<div className='flex-1' />
								<VelocityControl velocity={stats.velocity} onChange={nothing} window={1} />
							</div>
							{!readOnly && <AddStoryRow column='current' onAdded={nothing} onDetails={nothing} />}
							{!isEmpty && <BlankStories />}
						</div>
						<div className='flex-1 min-w-0 hidden sm:flex flex-col bg-slate-900/30'>
							<div className='flex h-11 shrink-0 items-center gap-2 px-3 border-b border-slate-700 bg-slate-900'>
								<span className='text-sm font-semibold text-slate-200'>Icebox</span>
							</div>
							{!readOnly && <AddStoryRow column='icebox' onAdded={nothing} onDetails={nothing} />}
						</div>
					</div>
				</div>
			</div>
		</BoardViewerProvider>
	)
}
