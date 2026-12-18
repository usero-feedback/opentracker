import { LIST_WINDOW } from '~/utils/list-window'

export function ShowMore({ hidden, onShowMore }: { hidden: number; onShowMore: () => void }) {
	if (hidden <= 0) return null
	return (
		<button
			type='button'
			onClick={onShowMore}
			className='w-full px-3 py-2 text-xs text-left text-slate-400 hover:text-slate-200 hover:bg-slate-800/60 border-t border-slate-700/50 transition-colors'
		>
			Show {Math.min(hidden, LIST_WINDOW)} more <span className='text-slate-500'>of {hidden}</span>
		</button>
	)
}
