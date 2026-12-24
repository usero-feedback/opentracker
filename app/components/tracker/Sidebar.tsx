import {
	Archive,
	CheckCircle2,
	LayoutList,
	TrendingUp,
	FolderOpen,
	ChevronRight,
	Eye,
	Globe,
	Lock,
	Download,
	LogOut,
	Terminal,
	Users,
	UserRound,
	SlidersHorizontal,
} from 'lucide-react'
import { Link, useFetcher } from 'react-router'
import { Wordmark } from '~/components/Wordmark'
import { cn } from '~/lib/utils'
import { useBoardViewer } from './BoardAccess'
import { EpicIcon } from './EpicMark'
import { Kbd } from './ShortcutsDialog'

type ViewType = 'current' | 'icebox' | 'done' | 'mine' | 'epics'

interface SidebarItemProps {
	icon: typeof LayoutList
	label: string
	count?: number | null
	detail?: string
	active?: boolean
	onClick?: () => void
}

function SidebarItem({ icon: Icon, label, count, detail, active, onClick }: SidebarItemProps) {
	return (
		<button
			onClick={onClick}
			aria-current={active ? 'page' : undefined}
			className={cn(
				'relative w-full flex items-center gap-3 px-3 py-2 text-left transition-colors rounded-sm',
				active ? 'bg-slate-700/50 text-slate-100' : 'text-slate-400 hover:bg-slate-800/60 hover:text-slate-200',
			)}
		>
			{/* The bar marks the open view, so a hover left behind by a closed dialog never reads as selected */}
			{active && <span aria-hidden className='absolute inset-y-1.5 left-0 w-0.5 rounded-full bg-blue-400' />}
			<Icon className='h-4 w-4 shrink-0' />
			<span className='text-sm flex-1'>{label}</span>
			{typeof count === 'number' && <span className='text-xs text-slate-500'>{count}</span>}
			{detail && <span className='text-xs text-slate-500'>{detail}</span>}
		</button>
	)
}

interface SidebarProps {
	projectName: string
	activeView: ViewType
	onViewChange: (view: ViewType) => void
	onVelocityClick?: () => void
	/** null while the board is opening, as with the counts below */
	stats: {
		iceboxCount: number
		doneCount: number
	} | null
	onNavigate?: () => void // Called when navigating (to close mobile drawer)
	isPublic?: boolean
	/** Owners only */
	onShareClick?: () => void
	/** Anyone on the project, not the public */
	membersHref?: string
	memberCount?: number | null
	/** Owners only */
	settingsHref?: string
	/** Owners and members: the export path without its extension; .csv is Pivotal's format, .json the full export */
	exportPath?: string
	onShortcutsClick?: () => void
	/** Stories you own that aren't accepted; undefined hides My work (viewers and the public own nothing) */
	myWorkCount?: number | null
	/** undefined hides Epics: someone who can't add one, on a board with none */
	epicCount?: number | null
	/** Only the ways back to the projects work until the board is here */
	opening?: boolean
	className?: string
}

const exportLinkClass =
	'w-full flex items-center gap-3 px-3 py-2 text-left transition-colors rounded-sm text-slate-400 hover:bg-slate-800 hover:text-slate-200'

// A visitor's way to their own board
function VisitorAction({ signedIn }: { signedIn: boolean }) {
	return (
		<Link
			to={signedIn ? '/tracker?list' : '/signup'}
			className='flex h-9 w-full items-center justify-center whitespace-nowrap rounded bg-blue-600 px-2 text-xs font-semibold text-white transition-colors hover:bg-blue-500 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-300 focus-visible:ring-offset-2 focus-visible:ring-offset-slate-900'
		>
			{signedIn ? 'Your projects' : 'Start your own project'}
		</Link>
	)
}

export function Sidebar({
	projectName,
	activeView,
	onViewChange,
	onVelocityClick,
	stats,
	onNavigate,
	isPublic,
	onShareClick,
	membersHref,
	memberCount,
	settingsHref,
	exportPath,
	onShortcutsClick,
	myWorkCount,
	epicCount,
	opening,
	className,
}: SidebarProps) {
	const { readOnly, signedIn, onTeam } = useBoardViewer()
	const logoutFetcher = useFetcher()
	const handleViewChange = (view: ViewType) => {
		onViewChange(view)
		onNavigate?.()
	}

	const handleVelocityClick = () => {
		onVelocityClick?.()
		onNavigate?.()
	}
	return (
		<div className={cn('w-52 h-full shrink-0 bg-slate-900 border-r border-slate-800 flex flex-col', className)}>
			{/* Project Header */}
			<div className='p-3 border-b border-slate-800'>
				<Link to={onTeam ? '/tracker' : '/'} className='block mb-3'>
					<Wordmark className='text-base' />
				</Link>
				{readOnly ? (
					<div className='text-sm'>
						<h1 className='text-slate-100 font-medium leading-snug break-words'>{projectName}</h1>
						<p className='mt-1 flex items-center gap-1.5 text-xs text-slate-500'>
							<Eye className='h-3.5 w-3.5' />
							View only
						</p>
					</div>
				) : (
					<Link
						to='/tracker?list'
						replace={opening}
						preventScrollReset={opening}
						className='flex items-center gap-2 text-sm text-slate-400 hover:text-slate-200 active:text-blue-400 transition-colors group'
					>
						<FolderOpen className='h-4 w-4' />
						<span className='truncate flex-1'>{projectName}</span>
						<ChevronRight className='h-3 w-3 opacity-70 group-hover:opacity-100' />
					</Link>
				)}
			</div>

			{readOnly && (
				<div className='p-2 border-b border-slate-800'>
					<VisitorAction signedIn={signedIn} />
				</div>
			)}

			{/* Navigation */}
			<nav inert={opening} className='flex-1 p-2 space-y-0.5 overflow-y-auto'>
				{/* No count: the board holds the Icebox too, and each column shows its own */}
				<SidebarItem
					icon={LayoutList}
					label='Board'
					active={activeView === 'current'}
					onClick={() => handleViewChange('current')}
				/>
				{myWorkCount !== undefined && (
					<SidebarItem
						icon={UserRound}
						label='My work'
						count={myWorkCount}
						active={activeView === 'mine'}
						onClick={() => handleViewChange('mine')}
					/>
				)}
				<SidebarItem
					icon={Archive}
					label='Icebox'
					count={stats?.iceboxCount}
					active={activeView === 'icebox'}
					onClick={() => handleViewChange('icebox')}
				/>
				<SidebarItem
					icon={CheckCircle2}
					label='Done'
					count={stats?.doneCount}
					active={activeView === 'done'}
					onClick={() => handleViewChange('done')}
				/>
				{epicCount !== undefined && (
					<SidebarItem
						icon={EpicIcon}
						label='Epics'
						count={epicCount}
						active={activeView === 'epics'}
						onClick={() => handleViewChange('epics')}
					/>
				)}

				<div className='pt-4' />
				{membersHref && (
					<Link
						to={membersHref}
						className='w-full flex items-center gap-3 px-3 py-2 text-left transition-colors rounded-sm text-slate-400 hover:bg-slate-800/60 hover:text-slate-200'
					>
						<Users className='h-4 w-4 shrink-0' />
						<span className='text-sm flex-1'>Members</span>
						{typeof memberCount === 'number' && <span className='text-xs text-slate-500'>{memberCount}</span>}
					</Link>
				)}
				{settingsHref && (
					<Link
						to={settingsHref}
						className='w-full flex items-center gap-3 px-3 py-2 text-left transition-colors rounded-sm text-slate-400 hover:bg-slate-800/60 hover:text-slate-200'
					>
						<SlidersHorizontal className='h-4 w-4 shrink-0' />
						<span className='text-sm flex-1'>Settings</span>
					</Link>
				)}
				{onShareClick && (
					<SidebarItem
						icon={isPublic ? Globe : Lock}
						label='Sharing'
						detail={isPublic ? 'Public' : 'Private'}
						onClick={() => {
							onShareClick()
							onNavigate?.()
						}}
					/>
				)}
				{exportPath && (
					<>
						<a href={`${exportPath}.csv`} download className={exportLinkClass}>
							<Download className='h-4 w-4 shrink-0' />
							<span className='text-sm flex-1'>Export CSV</span>
						</a>
						<a href={`${exportPath}.json`} download className={exportLinkClass}>
							<Download className='h-4 w-4 shrink-0' />
							<span className='text-sm flex-1'>Export everything (JSON)</span>
						</a>
					</>
				)}
				<SidebarItem icon={TrendingUp} label='Velocity' onClick={handleVelocityClick} />
			</nav>

			{/* Keyboards are a desktop thing; the mobile drawer leaves this out */}
			{onShortcutsClick && (
				<button
					type='button'
					inert={opening}
					onClick={onShortcutsClick}
					className='hidden md:flex items-center justify-between gap-2 mx-2 mb-2 px-3 py-2 rounded-sm text-xs text-slate-500 hover:bg-slate-800 hover:text-slate-300 transition-colors'
				>
					Shortcuts
					<Kbd>?</Kbd>
				</button>
			)}
			{onTeam && (
				<div inert={opening} className='p-2 border-t border-slate-800 space-y-0.5'>
					<Link
						to='/profile#api-keys'
						className='w-full flex items-center gap-3 px-3 py-2 rounded-sm text-sm text-slate-400 transition-colors hover:bg-slate-800 hover:text-slate-200'
					>
						<Terminal className='h-4 w-4 shrink-0' />
						Connect an agent
					</Link>
					<button
						type='button'
						onClick={() => logoutFetcher.submit({}, { action: '/logout', method: 'post' })}
						disabled={logoutFetcher.state !== 'idle'}
						className='w-full flex items-center gap-3 px-3 py-2 rounded-sm text-left text-sm text-slate-400 transition-colors hover:bg-slate-800 hover:text-slate-200 disabled:opacity-60'
					>
						<LogOut className='h-4 w-4 shrink-0' />
						Log out
					</button>
				</div>
			)}
		</div>
	)
}
