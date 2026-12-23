import { OctagonX, Plus, Search } from 'lucide-react'
import { useState, useMemo } from 'react'
import type { LoaderFunctionArgs, MetaFunction } from 'react-router'
import { data, Link, redirect, useLoaderData } from 'react-router'
import { BoardPeopleProvider } from '~/components/tracker/BoardAccess'
import { MyWorkSection } from '~/components/tracker/MyWorkView'
import { StoryCard } from '~/components/tracker/StoryCard'
import { TrackerHeader } from '~/components/tracker/TrackerHeader'
import { Button } from '~/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '~/components/ui/card'
import { Input } from '~/components/ui/input'
import { isMemberRole } from '~/utils/board-access'
import { getPrisma } from '~/utils/db.server'
import { myWorkCards, projectStats, STATS_PROJECT_SELECT } from '~/utils/overview.server'
import { yourself } from '~/utils/owners'
import { asPerson, claimedUserId, requireUser } from '~/utils/session.server'

export const meta: MetaFunction = () => {
	return [
		{ title: 'Projects · opentracker' },
		{ name: 'description', content: 'View and manage your projects' },
		{ name: 'robots', content: 'noindex' },
	]
}

function formatRelativeTime(date: Date): string {
	const now = new Date()
	const diffInMs = now.getTime() - date.getTime()
	const diffInSeconds = Math.floor(diffInMs / 1000)
	const diffInMinutes = Math.floor(diffInSeconds / 60)
	const diffInHours = Math.floor(diffInMinutes / 60)
	const diffInDays = Math.floor(diffInHours / 24)

	if (diffInDays > 365) {
		const years = Math.floor(diffInDays / 365)
		return `${years} ${years === 1 ? 'year' : 'years'} ago`
	}
	if (diffInDays > 30) {
		const months = Math.floor(diffInDays / 30)
		return `${months} ${months === 1 ? 'month' : 'months'} ago`
	}
	if (diffInDays > 0) {
		return `${diffInDays} ${diffInDays === 1 ? 'day' : 'days'} ago`
	}
	if (diffInHours > 0) {
		return `${diffInHours} ${diffInHours === 1 ? 'hour' : 'hours'} ago`
	}
	if (diffInMinutes > 0) {
		return `${diffInMinutes} ${diffInMinutes === 1 ? 'minute' : 'minutes'} ago`
	}
	return 'just now'
}

export const loader = async ({ request, context }: LoaderFunctionArgs) => {
	const prisma = getPrisma({ context })
	const claimedId = await claimedUserId(request, context)
	// Read beside the check that the session still stands; requireUser throws before any of it is used
	const [user, memberships] = await Promise.all([
		requireUser(request, context),
		prisma.projectMember.findMany({
			where: { userId: claimedId ?? '' },
			orderBy: { project: { updatedAt: 'desc' } },
			select: { role: true, project: { select: { name: true, updatedAt: true, ...STATS_PROJECT_SELECT } } },
		}),
	])
	const projects = memberships.flatMap(m => (isMemberRole(m.role) ? [{ ...m.project, role: m.role }] : []))

	// Skip the list when there is nothing to choose from, unless it was asked for (?list)
	const wantsList = new URL(request.url).searchParams.has('list')
	if (projects.length === 0 && !wantsList) {
		return redirect('/tracker/new')
	}
	if (projects.length === 1 && !wantsList) {
		return redirect(`/tracker/${projects[0].id}`)
	}

	const [stats, myWork] = await Promise.all([projectStats(prisma, projects), myWorkCards(prisma, user.id, projects)])
	return data({
		projects: projects.flatMap(({ id, name, role, updatedAt, iterationLength }) => {
			const projectStats = stats.get(id)
			return projectStats ? [{ id, name, role, updatedAt, iterationLength, stats: projectStats }] : []
		}),
		myWork,
		me: yourself(await asPerson(user, context)),
	})
}

type ProjectGroup = 'recent' | 'thisMonth' | 'older'

function groupProjectsByRecency(projects: Array<{ updatedAt: Date }>): Map<ProjectGroup, number[]> {
	const now = new Date()
	const groups = new Map<ProjectGroup, number[]>([
		['recent', []],
		['thisMonth', []],
		['older', []],
	])

	projects.forEach((project, index) => {
		const updatedAt = new Date(project.updatedAt)
		const diffInMs = now.getTime() - updatedAt.getTime()
		const diffInDays = Math.floor(diffInMs / (1000 * 60 * 60 * 24))

		if (diffInDays <= 7) {
			groups.get('recent')?.push(index)
		} else if (diffInDays <= 30) {
			groups.get('thisMonth')?.push(index)
		} else {
			groups.get('older')?.push(index)
		}
	})

	return groups
}

export default function TrackerIndex() {
	const { projects, myWork, me } = useLoaderData<typeof loader>()
	const [searchTerm, setSearchTerm] = useState('')

	const filteredProjects = useMemo(() => {
		if (!searchTerm.trim()) {
			return projects
		}
		return projects.filter(project => project.name.toLowerCase().includes(searchTerm.toLowerCase()))
	}, [projects, searchTerm])

	const shownWork = useMemo(
		() => myWork.filter(work => filteredProjects.some(project => project.id === work.project.id)),
		[myWork, filteredProjects],
	)

	const groupedProjectIndices = useMemo(() => {
		return groupProjectsByRecency(filteredProjects)
	}, [filteredProjects])

	const renderProjectGroup = (groupName: string, projectIndices: number[]) => {
		if (projectIndices.length === 0) {
			return null
		}

		return (
			<div key={groupName} className='mb-8'>
				<h2 className='text-xl font-semibold mb-4 text-slate-300'>{groupName}</h2>
				<div className='grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4'>
					{projectIndices.map(index => {
						const project = filteredProjects[index]
						const { stats } = project
						return (
							<Link key={project.id} to={`/tracker/${project.id}`} className='block'>
								<Card className='hover:border-slate-600 transition-colors cursor-pointer h-full'>
									<CardHeader>
										<div className='flex items-start justify-between gap-3'>
											<CardTitle className='text-lg'>{project.name}</CardTitle>
											{project.role !== 'owner' && (
												<span className='shrink-0 rounded-full border border-slate-700 px-2 py-0.5 text-xs capitalize text-slate-400'>
													{project.role}
												</span>
											)}
										</div>
										<CardDescription className='flex flex-wrap items-center gap-x-3 gap-y-1'>
											<span>
												{stats.stories} {stats.stories === 1 ? 'story' : 'stories'}
											</span>
											{stats.delivered > 0 && (
												<span className='flex items-center gap-1.5 font-medium text-amber-300'>
													<span aria-hidden className='h-1.5 w-1.5 rounded-full bg-amber-400' />
													{stats.delivered} to review
												</span>
											)}
											{stats.blocked > 0 && (
												<span className='flex items-center gap-1 font-medium text-red-300'>
													<OctagonX aria-hidden className='h-3.5 w-3.5' />
													{stats.blocked} blocked
												</span>
											)}
										</CardDescription>
									</CardHeader>
									<CardContent>
										<div className='text-sm text-slate-400 space-y-1'>
											{stats.plannedPoints > 0 && (
												<div className='font-medium text-slate-200'>
													This iteration: {stats.acceptedPoints} of {stats.plannedPoints} points
												</div>
											)}
											<div>Velocity: {stats.velocity} points</div>
											<div>Iteration: {project.iterationLength} days</div>
											<div className='text-slate-500 text-xs mt-2'>Updated {formatRelativeTime(new Date(project.updatedAt))}</div>
										</div>
									</CardContent>
								</Card>
							</Link>
						)
					})}
				</div>
			</div>
		)
	}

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
							onChange={e => setSearchTerm(e.target.value)}
							className='pl-10 bg-slate-900 border-field text-slate-200 placeholder:text-slate-500'
						/>
					</div>
				</div>

				{filteredProjects.length === 0 ? (
					<div className='text-center py-12'>
						<p className='text-slate-400'>
							{searchTerm.trim() ? `No projects found matching "${searchTerm}"` : 'No projects yet. Create one to get started.'}
						</p>
					</div>
				) : (
					<>
						{renderProjectGroup('Recent', groupedProjectIndices.get('recent') ?? [])}
						{renderProjectGroup('This Month', groupedProjectIndices.get('thisMonth') ?? [])}
						{renderProjectGroup('Older', groupedProjectIndices.get('older') ?? [])}
						{shownWork.length > 0 && (
							<BoardPeopleProvider value={{ people: [], me }}>
								<section aria-labelledby='my-work'>
									<h2 id='my-work' className='text-xl font-semibold mb-4 text-slate-300'>
										My work
									</h2>
									<div className='grid grid-cols-1 lg:grid-cols-2 items-start gap-4'>
										{shownWork.map(({ project, count, hidden, groups }) => (
											<section
												key={project.id}
												aria-label={project.name}
												className='min-w-0 overflow-hidden rounded-xl border bg-slate-900/30'
											>
												<div className='flex items-center gap-2 bg-slate-900 px-3 py-2'>
													<h3 className='truncate text-sm font-semibold text-slate-200'>{project.name}</h3>
													<span className='text-xs tabular-nums text-slate-500'>{count}</span>
												</div>
												{groups.map(({ state, count, points, shown }) => (
													<MyWorkSection key={state} state={state} count={count} points={points}>
														{shown.map(story => (
															<StoryCard
																key={story.id}
																story={story}
																tasks={story.tasks}
																to={`/tracker/${project.id}?story=${story.number}`}
															/>
														))}
													</MyWorkSection>
												))}
												{hidden > 0 && (
													<Link
														to={`/tracker/${project.id}`}
														className='block px-3 py-2 text-xs text-slate-400 hover:bg-slate-800/60 hover:text-slate-200 transition-colors'
													>
														{hidden} more on the board
													</Link>
												)}
											</section>
										))}
									</div>
								</section>
							</BoardPeopleProvider>
						)}
					</>
				)}
			</div>
		</div>
	)
}
