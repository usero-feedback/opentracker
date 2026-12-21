import { zodResolver } from '@hookform/resolvers/zod'
import { useForm } from 'react-hook-form'
import { useFetcher, useLoaderData, type ActionFunctionArgs, type LoaderFunctionArgs, type MetaFunction } from 'react-router'
import { z } from 'zod'
import { passwordService } from '~/backend/passwordService'
import { RHFError } from '~/components/ErrorText'
import { GeneralErrorBoundary } from '~/components/GeneralErrorBoundary'
import { StatusButton } from '~/components/StatusButton'
import { Input } from '~/components/ui/input'
import { revokeUserLater } from '~/live/notify.server'
import { getPrisma } from '~/utils/db.server'
import { deserialise, jsonToFormData } from '~/utils/deserialise'
import { requireGoogleConfig } from '~/utils/google.server'
import { linkGoogle, matchGoogleAccount, resetAndLinkGoogle } from '~/utils/googleAccount.server'
import { backToLogin, finishGoogleSignIn, readPending } from '~/utils/googleSignIn.server'
import { authRateLimitResponse } from '~/utils/rateLimit.server'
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
	return { email: pending.email }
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
			const match = await matchGoogleAccount(prisma, google, null)
			if (match.status !== 'confirm') return finishGoogleSignIn(match, google, google.redirectTo, request, context)

			const { userId } = match
			if (input.type === 'password') {
				const account = await prisma.user.findUnique({ where: { id: userId }, select: { password: true } })
				const correct = account !== null && (await passwordService.verifyPassword(account.password, input.password))
				if (!correct) throw new Error('Incorrect password')
			}
			const user =
				input.type === 'password'
					? await linkGoogle(prisma, userId, google.googleId)
					: await resetAndLinkGoogle(prisma, userId, google.googleId)
			if (!user) throw new Error('Something changed while connecting. Try again.')
			if (input.type === 'reset') {
				const boards = await prisma.projectMember.findMany({ where: { userId }, select: { projectId: true } })
				for (const { projectId } of boards) revokeUserLater(context, projectId, userId)
			}
			return finishGoogleSignIn({ status: 'signIn', user, created: false }, google, google.redirectTo, request, context)
		},
		request,
		context,
	)
}

export default function ConnectGoogle() {
	const { email } = useLoaderData<typeof loader>()
	const passwordFetcher = useFetcher()
	const resetFetcher = useFetcher()
	const {
		handleSubmit,
		register,
		formState: { errors },
	} = useForm<PasswordForm>({ resolver: zodResolver(PasswordForm), defaultValues: { password: '' } })

	return (
		<div className='container mx-auto flex flex-col justify-center px-4 pb-32 pt-20'>
			<div className='mx-auto w-full max-w-sm'>
				<h1 className='text-3xl font-semibold tracking-tight text-slate-50'>Connect Google</h1>
				<p className='mt-3 text-sm text-slate-300'>{email} already has an account. Enter its password once to connect Google.</p>
				<form
					className='mt-8'
					onSubmit={handleSubmit(({ password }) =>
						passwordFetcher.submit(jsonToFormData({ type: 'password', password }), { method: 'post' }),
					)}
				>
					<Input {...register('password')} placeholder='Password' type='password' autoComplete='current-password' autoFocus />
					<RHFError errors={errors} name='password' />
					<StatusButton className='w-full bg-blue-600 text-white hover:bg-blue-500' status={passwordFetcher.state} type='submit'>
						Connect Google
					</StatusButton>
				</form>
				<details className='mt-8 rounded-lg border p-4 text-sm'>
					<summary className='cursor-pointer font-medium'>I don't know the password</summary>
					<p className='mt-3 text-slate-300'>
						You can connect Google without it. The password and all API keys on this account stop working, and everyone logged in
						to it is logged out. Projects are kept.
					</p>
					<form
						className='mt-4'
						onSubmit={event => {
							event.preventDefault()
							resetFetcher.submit(jsonToFormData({ type: 'reset' }), { method: 'post' })
						}}
					>
						<StatusButton className='w-full' status={resetFetcher.state} type='submit'>
							Remove password and connect
						</StatusButton>
					</form>
				</details>
			</div>
		</div>
	)
}

export const ErrorBoundary = GeneralErrorBoundary
