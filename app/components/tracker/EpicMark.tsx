import { Layers } from 'lucide-react'
import { cn } from '~/lib/utils'
import { useBoardViewer } from './BoardAccess'

export const EpicIcon = Layers

/** Sits before a label's name when the label is an epic; nothing otherwise. */
export function EpicMark({ labelId, className }: { labelId: string; className?: string }) {
	if (!useBoardViewer().epicLabelIds.has(labelId)) return null
	return <EpicIcon role='img' aria-label='Epic' className={cn('mr-1 inline h-3 w-3 shrink-0 align-[-2px]', className)} />
}
