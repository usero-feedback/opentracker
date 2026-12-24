import { Plus, Search } from 'lucide-react'
import type { ReactNode } from 'react'
import { Link } from 'react-router'
import { Button } from '~/components/ui/button'
import { Input } from '~/components/ui/input'
import { useOpening } from '~/hooks/use-opening'
import { Opening } from './Opening'
import { TrackerHeader } from './TrackerHeader'

interface ProjectsFrameProps {
	searchTerm?: string
	onSearch?: (searchTerm: string) => void
	children?: ReactNode
}

/** The projects page around its projects. */
export function ProjectsFrame({ searchTerm = '', onSearch, children }: ProjectsFrameProps) {
	return (
		<div className='min-h-screen bg-slate-950 text-slate-200'>
			<TrackerHeader />
			<div className='max-w-6xl mx-auto p-4 md:p-8'>
				<div className='flex items-center justify-between mb-8'>
					<div>
						<h1 className='text-3xl font-bold mb-2'>Your Projects</h1>
						<p className='text-slate-400'>Select a project to work on</p>
					</div>
					<Button variant='default' size='lg' asChild className='bg-blue-600 text-white hover:bg-blue-700'>
						<Link to='/tracker/new'>
							<Plus className='mr-2 h-4 w-4' />
							New Project
						</Link>
					</Button>
				</div>

				<div className='mb-6'>
					<div className='relative max-w-md'>
						<Search className='absolute left-3 top-1/2 transform -translate-y-1/2 h-4 w-4 text-slate-400' />
						<Input
							type='text'
							placeholder='Search projects...'
							value={searchTerm}
							readOnly={onSearch === undefined}
							onChange={e => onSearch?.(e.target.value)}
							className='pl-10 bg-slate-900 border-field text-slate-200 placeholder:text-slate-500'
						/>
					</div>
				</div>

				{children}
			</div>
		</div>
	)
}

/** On a board: the projects page opening. Without ?list it may lead straight back to the only board. */
export function ProjectsOpening() {
	const { to, late } = useOpening()
	const isProjects = to?.pathname === '/tracker' && new URLSearchParams(to.search).has('list')
	return <Opening name={isProjects ? 'your projects' : null} frame={isProjects && late && <ProjectsFrame />} />
}
