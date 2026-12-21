import { zodResolver } from '@hookform/resolvers/zod'
import { useCallback, useEffect } from 'react'
import { useForm } from 'react-hook-form'
import { useFetcher, useLocation, type ActionFunctionArgs, type LoaderFunctionArgs, type MetaFunction } from 'react-router'
import { z } from 'zod'
import { RHFError } from '~/components/ErrorText'
import { ForgotPasswordLink } from '~/components/ForgotPasswordLink'
import { GeneralErrorBoundary } from '~/components/GeneralErrorBoundary'
import { PasswordInput } from '~/components/PasswordInput'
import { StatusButton } from '~/components/StatusButton'
import { Button, buttonVariants } from '~/components/ui/button'
import { cn } from '~/lib/utils'
import { PasswordSchema } from '~/types'
import { closeOpenBoardsLater } from '~/utils/accountAccess.server'
import { getPrisma } from '~/utils/db.server'
import { deserialise, jsonToFormData } from '~/utils/deserialise'
import {
	findReset,
	forgetDestination,
	privatePageHeaders,
	readDestination,
	requirePasswordReset,
	resetPassword,
} from '~/utils/passwordReset.server'
import { authRateLimitResponse } from '~/utils/rateLimit.server'
import { routes } from '~/utils/routes'
import { createUserSessionAndRedirect } from '~/utils/session.server'
import { showToastOnError } from '~/utils/showToastOnError'

const PasswordForm = z.object({ password: PasswordSchema })
type PasswordForm = z.infer<typeof PasswordForm>

const Token = z.string().max(100)
const ResetRequest = z.discriminatedUnion('type', [
	z.object({ type: z.literal('check'), token: Token }),
	z.object({ type: z.literal('save'), token: Token, password: PasswordSchema }),
])

type LinkState =
	| { status: 'open'; email: string; apiKeys: number; openInvites: number; googleConnected: boolean }
	| { status: 'dead' }

export const meta: MetaFunction = () => [{ title: 'Set a new password · opentracker' }, { name: 'robots', content: 'noindex' }]

export const headers = () => privatePageHeaders

export const loader = ({ context }: LoaderFunctionArgs) => {
	requirePasswordReset(context)
	return null
}

// The token is in the part of the address browsers never send, so the page checks it with a POST
export const action = async ({ request, context }: ActionFunctionArgs) => {
	requirePasswordReset(context)
	const limited = await authRateLimitResponse(request, context, 'reset')
	if (limited) return limited
	return showToastOnError(
		async () => {
			const input = await deserialise(request, ResetRequest)
			const prisma = getPrisma({ context })
			if (input.type === 'check') {
				const reset = await findReset(prisma, input.token)
				if (!reset) return { status: 'dead' } satisfies LinkState
				const { email, apiKeys, openInvites, googleConnected } = reset
				return { status: 'open', email, apiKeys, openInvites, googleConnected } satisfies LinkState
			}
			const user = await resetPassword(prisma, input.token, input.password)
			if (!user) return { status: 'dead' } satisfies LinkState
			closeOpenBoardsLater(prisma, context, user.id)
			const destination = (await readDestination(request, context)) ?? routes.tracker
			const response = await createUserSessionAndRedirect(user, context, destination, request)
			response.headers.append('Set-Cookie', await forgetDestination(context))
			return response
		},
		request,
		context,
	)
}

// A rate limit answers with its message and an unexpected error with {}; both also show a toast
const LinkState: z.ZodType<LinkState> = z.discriminatedUnion('status', [
	z.object({
		status: z.literal('open'),
		email: z.string(),
		apiKeys: z.number(),
		openInvites: z.number(),
		googleConnected: z.boolean(),
	}),
	z.object({ status: z.literal('dead') }),
])
const linkState = (answer: unknown): LinkState | null => LinkState.safeParse(answer).data ?? null

const primary = 'w-full bg-blue-600 text-white hover:bg-blue-500'

export default function ResetPassword() {
	const { hash } = useLocation()
	// Another link opened in this tab changes only the hash, and starts over
	return <ResetLink key={hash} token={hash.slice(1)} />
}

function ResetLink({ token }: { token: string }) {
	const { submit: check, data: checked, state: checking } = useFetcher<unknown>()
	const saveFetcher = useFetcher<unknown>()

	const checkLink = useCallback(() => {
		void check(jsonToFormData({ type: 'check', token }), { method: 'post' })
	}, [check, token])
	useEffect(checkLink, [checkLink])

	const link = linkState(checked)
	const waiting = checked === undefined || checking !== 'idle'
	const dead = link?.status === 'dead' || linkState(saveFetcher.data)?.status === 'dead'

	return (
		<div className='container mx-auto flex flex-col justify-center px-4 pb-32 pt-20'>
			<div className='mx-auto w-full max-w-sm'>
				{dead ? (
					<div className='text-center'>
						<h1 className='text-3xl font-semibold tracking-tight text-slate-50'>This link doesn't work</h1>
						<p className='mt-3 text-balance text-sm leading-relaxed text-slate-300'>
							It may be used, too old, or replaced by a newer one.
						</p>
						<ForgotPasswordLink redirectTo={null} className={cn(buttonVariants(), primary, 'mt-8')}>
							Get a new link
						</ForgotPasswordLink>
					</div>
				) : link?.status === 'open' ? (
					<NewPasswordForm
						link={link}
						state={saveFetcher.state}
						onSave={password => void saveFetcher.submit(jsonToFormData({ type: 'save', token, password }), { method: 'post' })}
					/>
				) : (
					<div className='text-center'>
						<h1 className='text-3xl font-semibold tracking-tight text-slate-50'>Set a new password</h1>
						<p className='mt-3 text-sm leading-relaxed text-slate-300' role='status'>
							{waiting ? 'Checking your link...' : "Couldn't check your link."}
						</p>
						{!waiting && (
							<Button type='button' onClick={checkLink} className={cn(primary, 'mt-8')}>
								Try again
							</Button>
						)}
					</div>
				)}
			</div>
		</div>
	)
}

function NewPasswordForm({
	link,
	state,
	onSave,
}: {
	link: Extract<LinkState, { status: 'open' }>
	state: ReturnType<typeof useFetcher>['state']
	onSave: (password: string) => void
}) {
	const {
		handleSubmit,
		register,
		formState: { errors },
	} = useForm<PasswordForm>({ resolver: zodResolver(PasswordForm), defaultValues: { password: '' } })

	return (
		<>
			<div className='text-center'>
				<h1 className='text-3xl font-semibold tracking-tight text-slate-50'>Set a new password</h1>
				<p className='mt-3 text-balance text-sm leading-relaxed text-slate-300'>
					For <span className='font-medium text-slate-50 [overflow-wrap:anywhere]'>{link.email}</span>
				</p>
			</div>
			<form className='mt-8' onSubmit={handleSubmit(({ password }) => onSave(password))}>
				{/* Tells a password manager which account this is */}
				<input type='email' value={link.email} autoComplete='username' readOnly hidden />
				<PasswordInput {...register('password')} placeholder='New password' autoComplete='new-password' autoFocus />
				<RHFError errors={errors} name='password' />
				<div className='mb-6 mt-4 text-sm'>
					<p className='text-slate-50'>When you save:</p>
					<ul className='mt-2 list-disc space-y-1.5 pl-5 text-slate-300 marker:text-slate-500'>
						{link.apiKeys > 0 && (
							<li>{link.apiKeys === 1 ? 'Your API key stops working' : `Your ${link.apiKeys} API keys stop working`}</li>
						)}
						<li>Your other browsers are logged out</li>
						{link.googleConnected && <li>Continue with Google stops working until you connect it again with this password</li>}
						{link.openInvites > 0 && <li>Unaccepted invites from this account are cancelled</li>}
						<li>Projects stay, with their people and webhooks</li>
					</ul>
				</div>
				<StatusButton className={primary} status={state} disabled={state !== 'idle'} type='submit'>
					Save and log in
				</StatusButton>
			</form>
		</>
	)
}

export const ErrorBoundary = GeneralErrorBoundary
