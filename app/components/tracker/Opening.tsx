import type { ReactNode } from 'react'

/** Says once which page a click is opening, and covers this one with that page's frame. */
export function Opening({ name, frame }: { name: string | null; frame: ReactNode }) {
	return (
		<>
			<p role='status' className='sr-only'>
				{name !== null && `Opening ${name}`}
			</p>
			{frame && (
				<div aria-busy data-testid='opening' className='page-opening fixed inset-0 z-50 overflow-hidden bg-slate-950'>
					{frame}
				</div>
			)}
		</>
	)
}
