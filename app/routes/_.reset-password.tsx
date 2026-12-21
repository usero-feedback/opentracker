import { zodResolver } from '@hookform/resolvers/zod'
import { useEffect } from 'react'
import { useForm } from 'react-hook-form'
import { useFetcher, useLocation, type ActionFunctionArgs, type LoaderFunctionArgs, type MetaFunction } from 'react-router'
import { z } from 'zod'
import { RHFError } from '~/components/ErrorText'
import { ForgotPasswordLink } from '~/components/ForgotPasswordLink'
import { GeneralErrorBoundary } from '~/components/GeneralErrorBoundary'
import { PasswordInput } from '~/components/PasswordInput'
import { StatusButton } from '~/components/StatusButton'
import { PasswordSchema } from '~/types'
import { closeOpenBoards } from '~/utils/accountAccess.server'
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

type LinkState = { status: 'open'; email: string; apiKeys: number; openInvites: number } | { status: 'dead' }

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
				const { email, apiKeys, openInvites } = reset
				return { status: 'open', email, apiKeys, openInvites } satisfies LinkState
			}
			const user = await resetPassword(prisma, input.token, input.password)
			if (!user) return { status: 'dead' } satisfies LinkState
			await closeOpenBoards(prisma, context, user.id)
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
	z.object({ status: z.literal('open'), email: z.string(), apiKeys: z.number(), openInvites: z.number() }),
	z.object({ status: z.literal('dead') }),
])
const linkState = (answer: unknown): LinkState | null => LinkState.safeParse(answer).data ?? null

export default function ResetPassword() {
	const { hash } = useLocation()
	const { submit: check, data: checked, state: checking } = useFetcher<unknown>()
	const saveFetcher = useFetcher<unknown>()

	useEffect(() => {
		void check(jsonToFormData({ type: 'check', token: hash.slice(1) }), { method: 'post' })
	}, [check, hash])

	const link = linkState(checked)
	const dead = link?.status === 'dead' || linkState(saveFetcher.data)?.status === 'dead'

	return (
		<div className='container mx-auto flex flex-col justify-center px-4 pb-32 pt-20'>
			<div className='mx-auto w-full max-w-sm'>
				{dead ? (
					<div className='text-center'>
						<h1 className='text-3xl font-semibold tracking-tight text-slate-50'>This link doesn't work</h1>
						<p className='mt-3 text-balance text-sm leading-relaxed text-slate-300'>
							A link works once, for 1 hour, and only the newest one works.
						</p>
						<ForgotPasswordLink redirectTo={null} />
					</div>
				) : link?.status === 'open' ? (
					<NewPasswordForm
						link={link}
						state={saveFetcher.state}
						onSave={password =>
							void saveFetcher.submit(jsonToFormData({ type: 'save', token: hash.slice(1), password }), { method: 'post' })
						}
					/>
				) : (
					<p className='text-center text-sm text-slate-300' role='status'>
						{checked === undefined || checking !== 'idle'
							? 'Checking your link...'
							: "Couldn't check your link. Reload to try again."}
					</p>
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
				<ul className='mb-5 list-disc space-y-1.5 pl-5 text-sm text-slate-300 marker:text-slate-500'>
					<li>Everyone logged in is logged out</li>
					{link.apiKeys > 0 && (
						<li>{link.apiKeys === 1 ? 'Your API key stops working' : `Your ${link.apiKeys} API keys stop working`}</li>
					)}
					{link.openInvites > 0 && <li>Unaccepted invites from this account are cancelled</li>}
					<li>Projects stay, with their people and webhooks</li>
				</ul>
				<StatusButton
					className='w-full bg-blue-600 text-white hover:bg-blue-500'
					status={state}
					disabled={state !== 'idle'}
					type='submit'
				>
					Save and log in
				</StatusButton>
			</form>
		</>
	)
}

export const ErrorBoundary = GeneralErrorBoundary
