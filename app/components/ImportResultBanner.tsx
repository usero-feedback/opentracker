import { CheckCircle2, X } from 'lucide-react'
import { useEffect, useState } from 'react'
import { useParams } from 'react-router'

export const importResultKey = (projectId: string) => `pivotal-import:${projectId}`

/** One line after a Pivotal import lands on the board; shown once, then forgotten. */
export function ImportResultBanner() {
	const { projectId } = useParams()
	const [text, setText] = useState<string | null>(null)

	useEffect(() => {
		if (!projectId) return
		const key = importResultKey(projectId)
		const stored = sessionStorage.getItem(key)
		if (stored === null) return
		sessionStorage.removeItem(key)
		setText(stored)
	}, [projectId])

	if (!text) return null
	return (
		<div
			role='status'
			className='flex items-start gap-2.5 border-b border-emerald-900/60 bg-emerald-950/40 px-3 py-2 text-sm text-emerald-100 md:px-4'
		>
			<CheckCircle2 className='mt-0.5 h-4 w-4 shrink-0 text-emerald-400' />
			<p className='flex-1 min-w-0'>{text}</p>
			<button
				type='button'
				onClick={() => setText(null)}
				aria-label='Dismiss'
				className='-my-0.5 rounded p-0.5 text-emerald-300/70 transition-colors hover:text-emerald-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400'
			>
				<X className='h-4 w-4' />
			</button>
		</div>
	)
}
