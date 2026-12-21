import { zodResolver } from '@hookform/resolvers/zod'
import { ChevronDown } from 'lucide-react'
import { useForm } from 'react-hook-form'
import {
	useActionData,
	useFetcher,
	useLoaderData,
	type ActionFunctionArgs,
	type LoaderFunctionArgs,
	type MetaFunction,
} from 'react-router'
import { z } from 'zod'
import { passwordService } from '~/backend/passwordService'
import { ForgotPasswordLink } from '~/components/ForgotPasswordLink'
import { GeneralErrorBoundary } from '~/components/GeneralErrorBoundary'
import { PasswordInput } from '~/components/PasswordInput'
import { StatusButton } from '~/components/StatusButton'
import { UnderPassword } from '~/components/UnderPassword'
import { closeOpenBoardsLater } from '~/utils/accountAccess.server'
import { getPrisma } from '~/utils/db.server'
import { deserialise, jsonToFormData } from '~/utils/deserialise'
import { requireGoogleConfig } from '~/utils/google.server'
import { linkGoogle, matchGoogleAccount, resetAndLinkGoogle } from '~/utils/googleAccount.server'
import { backToLogin, finishGoogleSignIn, readPending } from '~/utils/googleSignIn.server'
import { canResetPassword } from '~/utils/passwordReset.server'
import { authRateLimitResponse } from '~/utils/rateLimit.server'
import type { SignedInUser } from '~/utils/session.server'
import { showToastOnError } from '~/utils/showToastOnError'

export const meta: MetaFunction = () => [{ title: 'Connect Google · opentracker' }, { name: 'robots', content: 'noindex' }]

const PasswordForm = z.object({ password: z.string().min(1, 'Password is required') })
type PasswordForm = z.infer<typeof PasswordForm>

const ConnectRequest = z.discriminatedUnion('type', [
	z.object({ type: z.literal('password'), password: PasswordForm.shape.password }),
	z.object({ type: z.literal('reset') }),
])

const TIMED_OUT = 'Google sign-in timed out. Try again.'

export const loader = async ({ request, context }: LoaderFunctionArgs) => {
	requireGoogleConfig(context)
	const pending = await readPending(request, context)
	if (!pending || pending.expiresAt <= Date.now()) {
		throw await backToLogin(request, context, pending?.redirectTo ?? null, TIMED_OUT)
	}
	const { email, authoritative, redirectTo } = pending
	return { email, authoritative, redirectTo, canReset: canResetPassword(context) }
}

export const action = async ({ request, context }: ActionFunctionArgs) => {
	requireGoogleConfig(context)
	// Shares login's count, since it checks the same password
	const limited = await authRateLimitResponse(request, context, 'login')
	if (limited) return limited
	const google = await readPending(request, context)
	if (!google || google.expiresAt <= Date.now()) {
		return backToLogin(request, context, google?.redirectTo ?? null, TIMED_OUT)
	}
	return showToastOnError(
		async () => {
			const input = await deserialise(request, ConnectRequest)
			const prisma = getPrisma({ context })
			// Matched again, since the account may have changed while the page was open
			const match = await matchGoogleAccount(prisma, google)
			if (match.status !== 'confirm') return finishGoogleSignIn(match, google, google.redirectTo, request, context)

			const { userId } = match
			if (input.type === 'reset' && !google.authoritative) throw new Error('This account can only be connected with its password')
			let user: SignedInUser | null
			if (input.type === 'password') {
				const account = await prisma.user.findUnique({
					where: { id: userId },
					select: { id: true, password: true, sessionVersion: true },
				})
				const correct = account !== null && (await passwordService.verifyPassword(account.password, input.password))
				if (!correct) return { passwordError: 'Incorrect password' }
				user = await linkGoogle(prisma, account, google)
			} else {
				user = await resetAndLinkGoogle(prisma, userId, google)
			}
			if (!user) throw new Error('Something changed while connecting. Try again.')
			if (input.type === 'reset') closeOpenBoardsLater(prisma, context, userId)
			return finishGoogleSignIn({ status: 'signIn', user, created: false }, google, google.redirectTo, request, context)
		},
		request,
		context,
	)
}

export default function ConnectGoogle() {
	const { email, authoritative, redirectTo, canReset } = useLoaderData<typeof loader>()
	const passwordFetcher = useFetcher<{ passwordError?: string }>()
	const nativeAnswer = useActionData<{ passwordError?: string }>()
	const refused = passwordFetcher.state === 'idle' ? (passwordFetcher.data ?? nativeAnswer)?.passwordError : undefined
	const resetFetcher = useFetcher()
	const busy = passwordFetcher.state !== 'idle' || resetFetcher.state !== 'idle'
	const {
		handleSubmit,
		register,
		formState: { errors },
	} = useForm<PasswordForm>({ resolver: zodResolver(PasswordForm), defaultValues: { password: '' } })

	return (
		<div className='container mx-auto flex flex-col justify-center px-4 pb-32 pt-20'>
			<div className='mx-auto w-full max-w-sm'>
				<div className='text-center'>
					<h1 className='text-3xl font-semibold tracking-tight text-slate-50'>Connect Google</h1>
					<p className='mt-3 text-balance text-sm leading-relaxed text-slate-300'>
						<span className='font-medium text-slate-50 [overflow-wrap:anywhere]'>{email}</span> already has an account. Enter its
						password once to connect Google.
					</p>
				</div>
				<form
					method='post'
					className='mt-8'
					onSubmit={handleSubmit(({ password }) =>
						passwordFetcher.submit(jsonToFormData({ type: 'password', password }), { method: 'post' }),
					)}
				>
					{/* For a submit before React has loaded, as is the method */}
					<input type='hidden' name='type' value='password' />
					{/* Tells a password manager which account to fill */}
					<input type='email' value={email} autoComplete='username' readOnly hidden />
					<PasswordInput {...register('password')} placeholder='Password' autoComplete='current-password' autoFocus />
					<UnderPassword error={errors.password?.message ?? refused}>
						{/* With an address Google vouches for, the choice below is the shorter way */}
						{canReset && !authoritative && <ForgotPasswordLink redirectTo={redirectTo} />}
					</UnderPassword>
					<StatusButton
						className='w-full bg-blue-600 text-white hover:bg-blue-500'
						status={passwordFetcher.state}
						disabled={busy}
						type='submit'
					>
						Connect Google
					</StatusButton>
				</form>
				{authoritative && (
					<details className='group mt-4 text-sm'>
						<summary className='mx-auto flex w-fit cursor-pointer list-none items-center gap-1 py-2 text-slate-300 hover:text-slate-50 [&::-webkit-details-marker]:hidden'>
							I don't know the password
							<ChevronDown
								className='size-4 transition-transform group-open:rotate-180 motion-reduce:transition-none'
								aria-hidden
							/>
						</summary>
						<form
							className='mt-4 border-t border-slate-800 pt-6'
							onSubmit={event => {
								event.preventDefault()
								resetFetcher.submit(jsonToFormData({ type: 'reset' }), { method: 'post' })
							}}
						>
							<p className='text-slate-50'>You can connect without it:</p>
							<ul className='mt-2 list-disc space-y-1.5 pl-5 text-slate-300 marker:text-slate-500'>
								<li>The password and all API keys stop working</li>
								<li>Everyone logged in is logged out</li>
								<li>Unaccepted invites from this account are cancelled</li>
								<li>Projects stay, with their people and webhooks. Check those once you're in.</li>
							</ul>
							<StatusButton
								variant='outline'
								className='mt-5 w-full border-red-400/50 bg-transparent text-red-300 hover:bg-red-500/10 hover:text-red-200'
								status={resetFetcher.state}
								disabled={busy}
								type='submit'
							>
								Remove password and connect
							</StatusButton>
						</form>
					</details>
				)}
			</div>
		</div>
	)
}

export const ErrorBoundary = GeneralErrorBoundary
