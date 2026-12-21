import { zodResolver } from '@hookform/resolvers/zod'
import { ChevronDown, ChevronRight, Plus, Upload } from 'lucide-react'
import { useRef, useState } from 'react'
import { useForm } from 'react-hook-form'
import type { ActionFunctionArgs, LoaderFunctionArgs, MetaFunction } from 'react-router'
import { Link, redirect, useFetcher, useLoaderData, useNavigate } from 'react-router'
import { z } from 'zod'
import { RHFError } from '~/components/ErrorText'
import { RootErrorBoundary } from '~/components/GeneralErrorBoundary'
import {
	type ImportProgress,
	PivotalDropZone,
	type PivotalFile,
	PivotalFileSummary,
	readPivotalFile,
	runImport,
} from '~/components/PivotalImport'
import { StatusButton } from '~/components/StatusButton'
import { TrackerHeader } from '~/components/tracker/TrackerHeader'
import { Button } from '~/components/ui/button'
import { Input } from '~/components/ui/input'
import { Label } from '~/components/ui/label'
import { getPrisma } from '~/utils/db.server'
import { deserialise, jsonToFormData } from '~/utils/deserialise'
import { ownerMembership } from '~/utils/members.server'
import { requireUser } from '~/utils/session.server'
import { showToastOnError } from '~/utils/showToastOnError'

export const meta: MetaFunction = () => {
	return [
		{ title: 'New project · opentracker' },
		{ name: 'description', content: 'Start a project from a Pivotal Tracker export or from scratch.' },
		{ name: 'robots', content: 'noindex' },
	]
}

// Schema for backend validation (coerces strings to numbers)
const CreateProjectSchemaBackend = z.object({
	name: z.string().min(1, 'Project name is required'),
	velocity: z.coerce.number().min(1, 'Velocity must be at least 1').max(100, 'Velocity cannot exceed 100').default(10),
	iterationLength: z.coerce
		.number()
		.min(1, 'Iteration length must be at least 1')
		.max(30, 'Iteration length cannot exceed 30')
		.default(7),
})

// Schema for frontend validation (already typed as numbers from form)
const CreateProjectSchema = z.object({
	name: z.string().min(1, 'Project name is required'),
	velocity: z.number().min(1, 'Velocity must be at least 1').max(100, 'Velocity cannot exceed 100'),
	iterationLength: z.number().min(1, 'Iteration length must be at least 1').max(30, 'Iteration length cannot exceed 30'),
})
type CreateProjectSchema = z.infer<typeof CreateProjectSchema>

export const loader = async ({ request, context }: LoaderFunctionArgs) => {
	const user = await requireUser(request, context)
	// A first project has nowhere to cancel back to
	const hasProjects =
		(await getPrisma({ context }).projectMember.findFirst({ where: { userId: user.id }, select: { projectId: true } })) !== null
	// The importer is the new project's one member, so Pivotal names that are theirs become owners
	return { hasProjects, email: user.email }
}

export const action = ({ request, context }: ActionFunctionArgs) =>
	showToastOnError(
		async () => {
			const user = await requireUser(request, context)
			const prisma = getPrisma({ context })

			const parsed = await deserialise(request, CreateProjectSchemaBackend)

			const project = await prisma.project.create({
				data: {
					name: parsed.name,
					userId: user.id,
					members: ownerMembership(user.id),
					velocity: parsed.velocity,
					iterationLength: parsed.iterationLength,
				},
			})

			return redirect(`/tracker/${project.id}`)
		},
		request,
		context,
	)

const tileClass =
	'group flex min-h-36 flex-col justify-between gap-6 rounded-lg border border-slate-700 p-5 text-left transition-colors hover:border-slate-400 hover:bg-slate-800/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 focus-visible:ring-offset-2 focus-visible:ring-offset-slate-950'

export default function NewProject() {
	const { hasProjects, email } = useLoaderData<typeof loader>()
	const fetcher = useFetcher()
	const navigate = useNavigate()
	const [fromScratch, setFromScratch] = useState(false)
	const [showAdvanced, setShowAdvanced] = useState(false)
	const [pivotalFile, setPivotalFile] = useState<PivotalFile | null>(null)
	const [progress, setProgress] = useState<ImportProgress>(null)
	const [importError, setImportError] = useState<string | null>(null)
	const [rewriteLinks, setRewriteLinks] = useState(true)
	// The name we filled in from a file, so picking another file can replace it but never a typed name
	const prefilledName = useRef('')
	const {
		handleSubmit,
		register,
		getValues,
		setValue,
		formState: { errors },
	} = useForm<CreateProjectSchema>({
		resolver: zodResolver(CreateProjectSchema),
		defaultValues: {
			name: '',
			velocity: 10,
			iterationLength: 7,
		},
	})

	const onFile = async (file: File) => {
		setImportError(null)
		const read = await readPivotalFile(file, [email])
		setPivotalFile(read)
		const name = getValues('name').trim()
		if (read.status === 'ready' && (name === '' || name === prefilledName.current)) {
			prefilledName.current = read.projectName
			setValue('name', prefilledName.current, { shouldValidate: true })
		}
	}

	const backToChoice = () => {
		setPivotalFile(null)
		setImportError(null)
		setFromScratch(false)
	}

	const onSubmit = async (data: CreateProjectSchema) => {
		if (!pivotalFile) {
			fetcher.submit(jsonToFormData(data), { method: 'post' })
			return
		}
		if (pivotalFile.status !== 'ready' || progress) return
		const total = pivotalFile.summary.stories
		setImportError(null)
		setProgress({ done: 0, total })
		try {
			const projectId = await runImport(data.name, pivotalFile.source, { rewriteLinks }, done => setProgress({ done, total }))
			navigate(`/tracker/${projectId}`)
		} catch (error) {
			setImportError(error instanceof Error ? error.message : 'Saving the import failed. Try again.')
			setProgress(null)
		}
	}

	const storyCount = pivotalFile?.status === 'ready' ? pivotalFile.summary.stories : null
	const submitLabel = progress
		? `Importing ${progress.done.toLocaleString('en-US')} of ${progress.total.toLocaleString('en-US')}`
		: storyCount !== null
			? `Import ${storyCount.toLocaleString('en-US')} ${storyCount === 1 ? 'story' : 'stories'}`
			: pivotalFile
				? 'Import'
				: 'Create project'
	const linkCount = pivotalFile?.status === 'ready' ? pivotalFile.summary.links : 0
	const choosing = !pivotalFile && !fromScratch

	return (
		<div className='min-h-screen flex flex-col bg-slate-950 text-slate-200'>
			<TrackerHeader />
			<main className='mx-auto w-full max-w-2xl px-4 pt-12 pb-16 md:pt-20'>
				<h1 className='text-2xl font-semibold tracking-tight text-slate-50'>New project</h1>

				{choosing ? (
					<>
						<div className='mt-6 grid gap-3 sm:grid-cols-2'>
							<PivotalDropZone onFile={onFile} />
							<button type='button' onClick={() => setFromScratch(true)} className={tileClass}>
								<span className='flex h-9 w-9 items-center justify-center rounded-md bg-slate-800 text-slate-300 transition-colors group-hover:text-slate-100'>
									<Plus className='h-4 w-4' />
								</span>
								<span>
									<span className='block text-base font-medium text-slate-100'>Start from scratch</span>
									<span className='mt-1 block text-xs text-slate-500'>Name it, then add stories</span>
								</span>
							</button>
						</div>
						{hasProjects && (
							<Button type='button' variant='ghost' asChild className='mt-4 -ml-3 text-slate-400 hover:text-slate-200'>
								<Link to='/tracker?list'>Cancel</Link>
							</Button>
						)}
					</>
				) : (
					<form onSubmit={handleSubmit(onSubmit)} className='mt-6 max-w-md space-y-4'>
						{pivotalFile && (
							<PivotalFileSummary file={pivotalFile} progress={progress} error={importError} onRemove={backToChoice} />
						)}

						<div className='space-y-2'>
							<Label htmlFor='name'>Project name</Label>
							<Input
								id='name'
								{...register('name')}
								type='text'
								autoFocus={!pivotalFile}
								className='bg-slate-800 border-slate-700 text-slate-200'
							/>
							<RHFError errors={errors} name='name' />
						</div>

						{linkCount > 0 && (
							<label className='flex w-fit cursor-pointer items-start gap-2.5 text-sm text-slate-300'>
								<input
									type='checkbox'
									checked={rewriteLinks}
									disabled={progress !== null}
									onChange={e => setRewriteLinks(e.target.checked)}
									className='mt-0.5 h-4 w-4 shrink-0 accent-blue-500'
								/>
								{linkCount === 1
									? 'Point 1 old Pivotal link at the new story'
									: `Point ${linkCount.toLocaleString('en-US')} old Pivotal links at the new stories`}
							</label>
						)}

						{/* An import takes these from the export */}
						{!pivotalFile && (
							<button
								type='button'
								onClick={() => setShowAdvanced(!showAdvanced)}
								className='flex items-center gap-1 text-sm text-slate-400 hover:text-slate-300 transition-colors'
							>
								{showAdvanced ? <ChevronDown className='h-4 w-4' /> : <ChevronRight className='h-4 w-4' />}
								Advanced settings
							</button>
						)}

						{showAdvanced && !pivotalFile && (
							<div className='space-y-4 pl-5 border-l border-slate-700'>
								<div className='space-y-2'>
									<Label htmlFor='velocity'>Velocity (points per iteration)</Label>
									<Input
										id='velocity'
										{...register('velocity', { valueAsNumber: true })}
										type='number'
										min='1'
										max='100'
										className='bg-slate-800 border-slate-700 text-slate-200'
									/>
									<RHFError errors={errors} name='velocity' />
								</div>

								<div className='space-y-2'>
									<Label htmlFor='iterationLength'>Iteration length (days)</Label>
									<Input
										id='iterationLength'
										{...register('iterationLength', { valueAsNumber: true })}
										type='number'
										min='1'
										max='30'
										className='bg-slate-800 border-slate-700 text-slate-200'
									/>
									<RHFError errors={errors} name='iterationLength' />
								</div>
							</div>
						)}

						<div className='flex items-center justify-end gap-2 pt-4'>
							<Button
								type='button'
								variant='ghost'
								onClick={backToChoice}
								disabled={progress !== null}
								className='text-slate-400 hover:text-slate-200'
							>
								Back
							</Button>
							<StatusButton
								type='submit'
								status={progress ? 'pending' : fetcher.state}
								disabled={pivotalFile?.status === 'invalid' || progress !== null}
							>
								{pivotalFile ? <Upload className='h-4 w-4' /> : <Plus className='h-4 w-4' />}
								{submitLabel}
							</StatusButton>
						</div>
					</form>
				)}
			</main>
		</div>
	)
}

// Not under _, so its error page brings its own wordmark
export const ErrorBoundary = RootErrorBoundary
