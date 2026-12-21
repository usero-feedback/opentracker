import type { ReactNode } from 'react'
import { Link } from 'react-router'
import { redirectToKey } from '~/types'
import { routes } from '~/utils/routes'

interface ForgotPasswordLinkProps {
	redirectTo: string | null
	className?: string
	children?: ReactNode
}

/** A full page load, so analytics already running here don't follow. */
export function ForgotPasswordLink({ redirectTo, className, children = 'Forgot password?' }: ForgotPasswordLinkProps) {
	const search = redirectTo === null ? '' : `?${new URLSearchParams({ [redirectToKey]: redirectTo }).toString()}`
	return (
		<Link
			to={`${routes.forgotPassword}${search}`}
			reloadDocument
			className={className ?? 'text-sm text-slate-300 underline hover:text-slate-50'}
		>
			{children}
		</Link>
	)
}
