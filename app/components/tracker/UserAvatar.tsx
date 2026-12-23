import { useRouteLoaderData } from 'react-router'
import { User } from 'lucide-react'
import { GithubMark } from '~/components/GithubMark'
import { isGitHubName } from '~/github/actor'
import { cn } from '~/lib/utils'
import { displayName } from '~/utils/person-name'
import type { loader as rootLoader } from '~/root'

/** The signed-in person's display name, for what they are about to write. */
export function useCurrentUserName(): string | null {
	const user = useRouteLoaderData<typeof rootLoader>('root')?.user
	return user ? displayName(user) : null
}

export function UserAvatar({ name, className }: { name: string | null; className?: string }) {
	const initial = name === null ? undefined : Array.from(name)[0]?.toUpperCase()
	return (
		<div
			className={cn(
				'w-6 h-6 rounded-full bg-slate-600 flex items-center justify-center shrink-0 text-[11px] font-semibold text-slate-200',
				className,
			)}
			aria-hidden
		>
			{name !== null && isGitHubName(name) ? (
				<GithubMark className='h-3.5 w-3.5' />
			) : (
				(initial ?? <User className='h-3.5 w-3.5 text-slate-400' />)
			)}
		</div>
	)
}
