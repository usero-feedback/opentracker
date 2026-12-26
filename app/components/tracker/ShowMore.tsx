import { LIST_WINDOW } from '~/utils/list-window'

// Fixed locale so server and client render the same separator
const count = new Intl.NumberFormat('en-US')

export function ShowMore({
	hidden,
	onShowMore,
	loading = false,
}: {
	hidden: number
	/** null: the list is as long as it gets, and the rest is in search */
	onShowMore: (() => void) | null
	loading?: boolean
}) {
	if (hidden <= 0) return null
	if (onShowMore === null) {
		return (
			<p className='border-t border-slate-700/50 px-3 py-2 text-xs text-slate-400'>
				{count.format(hidden)} older {hidden === 1 ? 'story is' : 'stories are'} in search
			</p>
		)
	}
	const next = Math.min(hidden, LIST_WINDOW)
	return (
		<button
			type='button'
			data-stop=''
			// Not disabled, which would drop the keyboard focus
			aria-disabled={loading}
			onClick={loading ? undefined : onShowMore}
			className='aria-disabled:animate-pulse w-full px-3 py-2 text-xs text-left text-slate-400 hover:text-slate-200 hover:bg-slate-800/60 border-t border-slate-700/50 transition-colors'
		>
			Show {count.format(next)} more
			{hidden > next && <span className='text-slate-500'> of {count.format(hidden)}</span>}
		</button>
	)
}
