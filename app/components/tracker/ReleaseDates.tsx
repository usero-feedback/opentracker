import { cn } from '~/lib/utils'
import { isRealDate } from '~/utils/deadline'
import { daysLate, formatIterationDate, formatProjectedDate } from '~/utils/iteration-planning'

/** "24 Jan", red with ", 5 days late" past the deadline, then "due 19 Jan"; late is unknown when the deadline is no real date. */
export function ReleaseDates({ projected, deadline }: { projected: Date | undefined; deadline: string | null }) {
	if (!projected && !deadline) return null
	const due = deadline && isRealDate(deadline) ? deadline : null
	const late = projected && due ? daysLate(projected, due) : 0
	return (
		<div data-testid='release-dates' className='mt-1 flex flex-wrap gap-x-3 px-1 text-xs text-blue-100'>
			{projected && (
				<span title='Projected finish' className={cn(late > 0 && 'font-semibold text-red-300')}>
					{formatProjectedDate(projected)}
					{late > 0 && `, ${late} ${late === 1 ? 'day' : 'days'} late`}
				</span>
			)}
			{deadline && (
				<span className='text-blue-200'>due {due ? formatIterationDate(new Date(due)) : `${deadline}, not a real date`}</span>
			)}
		</div>
	)
}
