import { Check, Copy } from 'lucide-react'
import { useState } from 'react'

/** A story's old id, for matching it to a commit or a document. Without a #, so it isn't read as the number here. */
export function PivotalId({ id }: { id: string }) {
	const [copied, setCopied] = useState(false)

	const copy = async () => {
		await navigator.clipboard.writeText(id)
		setCopied(true)
		setTimeout(() => setCopied(false), 1500)
	}

	return (
		<button
			type='button'
			onClick={copy}
			className='-my-1 -ml-1.5 inline-flex h-7 items-center gap-1.5 rounded px-1.5 text-xs text-slate-400 transition-colors hover:bg-slate-700 hover:text-slate-100 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-slate-400'
			title={copied ? 'Copied' : 'Copy Pivotal id'}
			aria-label={`Copy Pivotal id ${id}`}
		>
			{id}
			{copied ? <Check className='h-3.5 w-3.5 text-emerald-400' /> : <Copy className='h-3.5 w-3.5 text-slate-500' />}
		</button>
	)
}
