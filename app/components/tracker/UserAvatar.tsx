import { useRouteLoaderData } from 'react-router'
import { User } from 'lucide-react'
import { cn } from '~/lib/utils'
import type { loader as rootLoader } from '~/root'

// Projects have a single owner, so the signed-in user is the requester and every comment's author
export function useCurrentUserEmail(): string | null {
	return useRouteLoaderData<typeof rootLoader>('root')?.user?.email ?? null
}

export function UserAvatar({ email, className }: { email: string | null; className?: string }) {
	const initial = email?.charAt(0).toUpperCase()
	return (
		<div
			className={cn(
				'w-6 h-6 rounded-full bg-slate-600 flex items-center justify-center shrink-0 text-[11px] font-semibold text-slate-200',
				className,
			)}
			aria-hidden
		>
			{initial ?? <User className='h-3.5 w-3.5 text-slate-400' />}
		</div>
	)
}
