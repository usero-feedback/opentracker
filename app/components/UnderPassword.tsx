import type { ReactNode } from 'react'
import { ErrorText } from '~/components/ErrorText'

/** The line below a password field: what was wrong with it, and the way out when it's forgotten. */
export function UnderPassword({ error, children }: { error?: string; children?: ReactNode }) {
	return (
		<div className='mb-4 mt-1.5 flex min-h-5 items-baseline justify-between gap-4'>
			<div role='alert'>
				<ErrorText error={error} />
			</div>
			<div className='shrink-0'>{children}</div>
		</div>
	)
}
