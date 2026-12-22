import { useState, useEffect } from 'react'
import { useSubmit } from 'react-router'
import { Calendar } from 'lucide-react'
import { Button } from '~/components/ui/button'
import { Input } from '~/components/ui/input'
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '~/components/ui/dialog'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '~/components/ui/select'
import { Textarea } from '~/components/ui/textarea'
import { Label } from '~/components/ui/label'
import { jsonToFormData } from '~/utils/deserialise'
import { isEstimable } from '~/utils/project-settings'
import { useBoardViewer } from './BoardAccess'
import { createFetcherKey, type NewStoryForm } from './new-story'
import type { StoryType } from './types'

export type AddStoryDestination = 'current' | 'icebox'

interface AddStoryDialogProps {
	destination: AddStoryDestination | null
	/** Typed in the column's add row before opening the full form */
	initialTitle?: string
	onClose: () => void
	/** `saved` settles once the board has reloaded with the story, or the save failed */
	onAdded: (destination: AddStoryDestination, story: NewStoryForm, saved: Promise<void>) => void
	onCloseAutoFocus?: (event: Event) => void
}

export function AddStoryDialog({ destination, initialTitle = '', onClose, onAdded, onCloseAutoFocus }: AddStoryDialogProps) {
	const open = destination !== null
	// Keep the last destination while the dialog animates closed
	const [lastDestination, setLastDestination] = useState<AddStoryDestination>('icebox')
	if (destination !== null && destination !== lastDestination) setLastDestination(destination)
	const target = destination ?? lastDestination
	const onOpenChange = (next: boolean) => {
		if (!next) onClose()
	}
	const submit = useSubmit()
	const [title, setTitle] = useState('')
	const [description, setDescription] = useState('')
	const [storyType, setStoryType] = useState<StoryType>('feature')
	const [points, setPoints] = useState<string>('unestimated')
	const [deadline, setDeadline] = useState<string>('')
	const { pointValues, estimateBugsAndChores } = useBoardViewer()

	// Reset form state when dialog opens
	useEffect(() => {
		if (open) {
			setTitle(initialTitle)
			setDescription('')
			setStoryType('feature')
			setPoints('unestimated')
			setDeadline('')
		}
	}, [open, initialTitle])

	const handleSubmit = (e: React.FormEvent) => {
		e.preventDefault()
		const story: NewStoryForm = {
			type: 'create',
			id: crypto.randomUUID(),
			title,
			description,
			storyType,
			points: isEstimable(storyType, { estimateBugsAndChores }) ? points : 'unestimated',
			deadline: storyType === 'release' ? deadline : '',
			iterationId: target === 'current' ? 'current' : 'null',
		}
		const saved = submit(jsonToFormData(story), { method: 'POST', navigate: false, fetcherKey: createFetcherKey(story.id) })
		setTitle('')
		setDescription('')
		setStoryType('feature')
		setPoints('unestimated')
		setDeadline('')
		onAdded(target, story, saved)
		onClose()
	}

	return (
		<Dialog open={open} onOpenChange={onOpenChange}>
			<DialogContent onCloseAutoFocus={onCloseAutoFocus} className='bg-slate-900 border-slate-700 text-slate-200'>
				<DialogHeader>
					<DialogTitle className='text-slate-100'>Add Story</DialogTitle>
				</DialogHeader>
				<form onSubmit={handleSubmit} className='space-y-4'>
					<div className='space-y-2'>
						<Label htmlFor='title' className='text-slate-300'>
							Title
						</Label>
						<Input
							id='title'
							value={title}
							onChange={e => setTitle(e.target.value)}
							placeholder='As a user, I want to...'
							className='bg-slate-800 border-slate-700 text-slate-200'
							required
						/>
					</div>

					<div className='space-y-2'>
						<Label htmlFor='description' className='text-slate-300'>
							Description
						</Label>
						<Textarea
							id='description'
							value={description}
							onChange={e => setDescription(e.target.value)}
							onKeyDown={e => {
								if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
									e.preventDefault()
									e.currentTarget.form?.requestSubmit()
								}
							}}
							placeholder='Additional details...'
							className='bg-slate-800 border-slate-700 text-slate-200'
							rows={3}
						/>
					</div>

					<div className='grid grid-cols-1 sm:grid-cols-2 gap-4'>
						<div className='space-y-2'>
							<Label className='text-slate-300'>Type</Label>
							<Select value={storyType} onValueChange={v => setStoryType(v as StoryType)}>
								<SelectTrigger className='bg-slate-800 border-slate-700 text-slate-200'>
									<SelectValue />
								</SelectTrigger>
								<SelectContent className='bg-slate-800 border-slate-700'>
									<SelectItem value='feature'>Feature</SelectItem>
									<SelectItem value='bug'>Bug</SelectItem>
									<SelectItem value='chore'>Chore</SelectItem>
									<SelectItem value='release'>Release</SelectItem>
								</SelectContent>
							</Select>
						</div>

						{isEstimable(storyType, { estimateBugsAndChores }) && (
							<div className='space-y-2'>
								<Label className='text-slate-300'>Points</Label>
								<Select value={points} onValueChange={setPoints}>
									<SelectTrigger className='bg-slate-800 border-slate-700 text-slate-200'>
										<SelectValue placeholder='Unestimated' />
									</SelectTrigger>
									<SelectContent className='bg-slate-800 border-slate-700'>
										<SelectItem value='unestimated'>Unestimated</SelectItem>
										{pointValues.map(value => (
											<SelectItem key={value} value={String(value)}>
												{value}
											</SelectItem>
										))}
									</SelectContent>
								</Select>
							</div>
						)}
					</div>

					{/* Deadline for releases */}
					{storyType === 'release' && (
						<div className='space-y-2'>
							<Label htmlFor='deadline' className='text-slate-300 flex items-center gap-2'>
								<Calendar className='h-4 w-4' />
								Deadline
							</Label>
							<Input
								id='deadline'
								type='date'
								value={deadline}
								onChange={e => setDeadline(e.target.value)}
								className='bg-slate-800 border-slate-700 text-slate-200'
							/>
						</div>
					)}

					<div className='flex justify-end gap-2 pt-2'>
						<Button type='button' variant='ghost' onClick={onClose} className='text-slate-400 hover:text-slate-200'>
							Cancel
						</Button>
						<Button type='submit' className='bg-blue-600 hover:bg-blue-500'>
							{target === 'current' ? 'Add to Current' : 'Add to Icebox'}
						</Button>
					</div>
				</form>
			</DialogContent>
		</Dialog>
	)
}
