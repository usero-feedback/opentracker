import { useEffect, useState } from 'react'
import { Check, Link2, X } from 'lucide-react'
import { cn } from '~/lib/utils'
import { labelChip } from '~/utils/label-colors'
import { Markdown } from '~/components/ui/markdown'
import { isRealDate } from '~/utils/deadline'
import { openBlockers } from '~/utils/blockers'
import { nameTooltip } from '~/utils/person-name'
import { proofUrlLabel } from '~/utils/proof-url'
import { storyLink } from '~/utils/story-link'
import { stateLook, storyTypeConfig } from './constants'
import { inDialog, useBoardPeople } from './BoardAccess'
import { Monogram } from './OwnerStack'
import { BlockedPanel } from './Blocked'
import { CommentSection } from './CommentSection'
import { EpicMark } from './EpicMark'
import { PivotalId } from './PivotalId'
import { DescriptionPending } from './StoryDescription'
import { StoryHistory } from './StoryHistory'
import { useDescription } from './use-description'
import type { Story } from './types'

const rowLabel = 'w-32 shrink-0 text-xs text-slate-400 uppercase tracking-wide'

// The expanded card for people who can view the board but not change it
export function ReadOnlyStoryDetails({ story, onClose }: { story: Story; onClose: () => void }) {
	const [copied, setCopied] = useState(false)
	const { me } = useBoardPeople()
	const description = useDescription(story)
	const type = storyTypeConfig[story.type]
	const state = stateLook(story.state)
	const Icon = type.icon

	useEffect(() => {
		const onKeyDown = (e: KeyboardEvent) => {
			if (e.key === 'Escape' && !inDialog(e.target)) onClose()
		}
		document.addEventListener('keydown', onKeyDown)
		return () => document.removeEventListener('keydown', onKeyDown)
	}, [onClose])

	const copyLink = async () => {
		await navigator.clipboard.writeText(storyLink(window.location.href, story.number))
		setCopied(true)
		setTimeout(() => setCopied(false), 1600)
	}

	return (
		<div className='bg-slate-800 border-b border-slate-600 text-slate-200'>
			<div className='flex items-center gap-1 px-3 py-1.5 border-b border-slate-700 bg-slate-900'>
				<span className='text-xs font-mono text-slate-400 bg-slate-800 border border-slate-700 px-2 py-0.5 rounded'>
					TR-{story.number}
				</span>
				<button
					type='button'
					onClick={copyLink}
					className='inline-flex items-center gap-1.5 h-8 px-2 text-xs text-slate-400 hover:text-slate-100 hover:bg-slate-700 rounded transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-slate-400'
					aria-label='Copy link to story'
				>
					{copied ? <Check className='h-3.5 w-3.5 text-emerald-400' /> : <Link2 className='h-3.5 w-3.5' />}
					<span aria-live='polite'>{copied ? 'Copied' : 'Copy link'}</span>
				</button>
				<div className='flex-1' />
				<button
					type='button'
					onClick={onClose}
					className='h-8 w-8 inline-flex items-center justify-center text-slate-400 hover:text-slate-100 hover:bg-slate-700 rounded transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-slate-400'
					aria-label='Collapse story'
				>
					<X className='h-4 w-4' />
				</button>
			</div>

			<BlockedPanel note={story.blockedReason} blockers={openBlockers(story)} />

			<dl className='border-b border-slate-700'>
				<div className='flex items-center px-3 py-2 border-b border-slate-700'>
					<dt className={rowLabel}>Story type</dt>
					<dd className='flex items-center gap-2 text-xs capitalize'>
						<Icon className={cn('h-3.5 w-3.5', type.color)} />
						{story.type}
					</dd>
				</div>
				{story.type !== 'release' && (
					<div className='flex items-center px-3 py-2 border-b border-slate-700'>
						<dt className={rowLabel}>Points</dt>
						<dd className='text-xs'>{story.points ?? <span className='text-slate-500'>Unestimated</span>}</dd>
					</div>
				)}
				{story.type === 'release' && story.deadline && (
					<div className='flex items-center px-3 py-2 border-b border-slate-700'>
						<dt className={rowLabel}>Deadline</dt>
						<dd className='text-xs'>
							{isRealDate(story.deadline)
								? new Date(story.deadline + 'T00:00:00').toLocaleDateString('en-GB', {
										day: 'numeric',
										month: 'short',
										year: 'numeric',
									})
								: `${story.deadline}, not a real date`}
						</dd>
					</div>
				)}
				{story.proofUrl && (
					<div className='flex items-center px-3 py-2 border-b border-slate-700'>
						<dt className={rowLabel}>Proof</dt>
						<dd className='min-w-0'>
							<a
								href={story.proofUrl}
								target='_blank'
								rel='noopener noreferrer'
								className='block truncate text-xs text-sky-300 hover:text-sky-200 underline underline-offset-2'
							>
								{proofUrlLabel(story.proofUrl)}
							</a>
						</dd>
					</div>
				)}
				{story.requestedBy && (
					<div className='flex items-center px-3 py-2 border-b border-slate-700'>
						<dt className={rowLabel}>Requester</dt>
						<dd className='text-xs text-slate-300 truncate' title={nameTooltip(story.requestedBy, story.requestedByEmail)}>
							{story.requestedBy}
						</dd>
					</div>
				)}
				{story.owners.length > 0 && (
					<div className='flex items-center px-3 py-2 border-b border-slate-700'>
						<dt className={rowLabel}>Owners</dt>
						<dd className='flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-300 wrap-anywhere'>
							{story.owners.map((owner, i) => (
								<span
									key={owner.userId ?? `${owner.initials}-${i}`}
									className='inline-flex items-center gap-1.5'
									title={nameTooltip(owner.name, owner.email)}
								>
									<Monogram initials={owner.initials} mine={me !== null && owner.userId === me.userId} />
									{owner.name}
								</span>
							))}
						</dd>
					</div>
				)}
				<div className='flex items-center px-3 py-2'>
					<dt className={rowLabel}>State</dt>
					<dd>
						<span
							className={cn('inline-block text-xs px-2 py-0.5 rounded border', state.bgClass, state.textClass, state.borderClass)}
						>
							{state.label}
						</span>
					</dd>
				</div>
				{story.pivotalId !== null && (
					<div className='flex items-center border-t border-slate-700 px-3 py-2'>
						<dt className={rowLabel}>Pivotal id</dt>
						<dd>
							<PivotalId id={story.pivotalId} />
						</dd>
					</div>
				)}
			</dl>

			<div className='px-3 py-3 border-b border-slate-700'>
				<span className='block mb-2 text-xs text-slate-400 uppercase tracking-wide'>Description</span>
				{!description.isCurrent ? (
					<DescriptionPending failed={description.failed} retry={description.retry} />
				) : description.loaded?.text.trim() ? (
					<div className='p-3 bg-slate-700/40 rounded-md border border-slate-700'>
						<Markdown gfm>{description.loaded.text}</Markdown>
					</div>
				) : (
					<p className='text-xs text-slate-500'>No description</p>
				)}
			</div>

			{story.labels.length > 0 && (
				<div className='px-3 py-3'>
					<span className='block mb-2 text-xs text-slate-400 uppercase tracking-wide'>Labels</span>
					<div className='flex flex-wrap gap-2'>
						{story.labels.map(label => (
							<span key={label.id} className='text-xs px-2 py-1 rounded font-medium wrap-anywhere' style={labelChip(label.color)}>
								<EpicMark labelId={label.id} />
								{label.name}
							</span>
						))}
					</div>
				</div>
			)}

			<CommentSection
				storyId={story.id}
				storyNumber={story.number}
				state={story.state}
				comments={story.comments}
				commentCount={story.commentCount}
			/>

			<StoryHistory storyId={story.id} hasDescription={description.isCurrent} />
		</div>
	)
}
