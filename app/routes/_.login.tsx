import { zodResolver } from '@hookform/resolvers/zod'
import { useForm } from 'react-hook-form'
import {
	Link,
	useActionData,
	useFetcher,
	useLoaderData,
	useSearchParams,
	type ActionFunctionArgs,
	type LoaderFunctionArgs,
	type MetaFunction,
} from 'react-router'
import { z } from 'zod'
import { passwordService } from '~/backend/passwordService'
import { RHFError } from '~/components/ErrorText'
import { ForgotPasswordLink } from '~/components/ForgotPasswordLink'
import { GeneralErrorBoundary } from '~/components/GeneralErrorBoundary'
import { GoogleSignInLink } from '~/components/GoogleSignInLink'
import { PasswordInput } from '~/components/PasswordInput'
import { StatusButton } from '~/components/StatusButton'
import { UnderPassword } from '~/components/UnderPassword'
import { Input } from '~/components/ui/input'
import { EmailSchema, getRedirectToFromSearchParams, PasswordSchema } from '~/types'
import { trackEvent } from '~/utils/events.server'
import { getPrisma } from '~/utils/db.server'
import { deserialise, jsonToFormData } from '~/utils/deserialise'
import { googleConfig } from '~/utils/google.server'
import { inviteForRedirect, normaliseEmail } from '~/utils/members.server'
import { canResetPassword } from '~/utils/passwordReset.server'
import { authRateLimitResponse } from '~/utils/rateLimit.server'
import { pageMeta } from '~/utils/seo'
import { routes } from '~/utils/routes'
import { createUserSessionAndRedirect, getRedirectToFromRequest } from '~/utils/session.server'
import { showToastOnError } from '~/utils/showToastOnError'
import { isNullOrUndefined } from '~/utils/typecheck'

const SubmitAuthRequest = z.object({
	email: EmailSchema,
	password: PasswordSchema,
})
type SubmitAuthRequest = z.infer<typeof SubmitAuthRequest>

export const meta: MetaFunction = () =>
	pageMeta({ title: 'Log in · opentracker', description: 'Log in to your opentracker account.', path: '/login', noindex: true })

export const loader = async ({ request, context }: LoaderFunctionArgs) => ({
	invite: await inviteForRedirect(getPrisma({ context }), getRedirectToFromSearchParams(new URL(request.url).searchParams)),
	google: googleConfig(context) !== null,
	canReset: canResetPassword(context),
})

export const action = async ({ request, context }: ActionFunctionArgs) => {
	const limited = await authRateLimitResponse(request, context, 'login')
	if (limited) return limited
	return showToastOnError(
		async () => {
			const prisma = getPrisma({ context })
			const redirectTo = getRedirectToFromRequest(request)

			const parsed = await deserialise(request, SubmitAuthRequest)
			const existingUser = await prisma.user.findUnique({
				where: { email: normaliseEmail(parsed.email) },
			})
			// Same answer whether the email exists or not, so login can't be used to enumerate accounts.
			const invalid = { passwordError: 'Invalid email or password' }
			if (isNullOrUndefined(existingUser)) return invalid
			const isCorrectPassword = await passwordService.verifyPassword(existingUser.password, parsed.password)
			if (isCorrectPassword) {
				// Track login event (non-blocking, uses waitUntil)
				trackEvent('login', { method: 'email' }, request, context)

				return createUserSessionAndRedirect(existingUser, context, redirectTo, request)
			} else {
				return invalid
			}
		},
		request,
		context,
	)
}

export default function Component() {
	const fetcher = useFetcher<{ passwordError?: string }>()
	const nativeAnswer = useActionData<{ passwordError?: string }>()
	const refused = fetcher.state === 'idle' ? (fetcher.data ?? nativeAnswer)?.passwordError : undefined
	const [searchParams] = useSearchParams()
	const { invite, google, canReset } = useLoaderData<typeof loader>()
	const prefillEmail = invite?.email ?? ''
	const prefilled = prefillEmail !== ''

	const onSubmit = async (data: SubmitAuthRequest) => {
		fetcher.submit(jsonToFormData(data), {
			method: 'post',
		})
	}

	const {
		handleSubmit,
		register,
		formState: { errors },
	} = useForm<SubmitAuthRequest>({
		resolver: zodResolver(SubmitAuthRequest),
		defaultValues: { email: prefillEmail },
	})

	return (
		<div className='container flex flex-col justify-center pb-32 pt-20 mx-auto  px-4'>
			<div className='text-center'>
				<h1 className='text-3xl font-semibold tracking-tight text-slate-50'>Log in</h1>
				{invite && (
					<p className='mt-3 text-sm text-slate-300'>
						{invite.inviterName} invited you to {invite.projectName}.
					</p>
				)}
			</div>
			<div className='mx-auto mt-8 min-w-full max-w-sm sm:min-w-[368px]'>
				{google && <GoogleSignInLink />}
				{/* The method keeps the password out of the address when this is submitted before React has loaded */}
				<form method='post' onSubmit={handleSubmit(onSubmit)}>
					<div>
						<Input {...register('email')} placeholder='Email' type='email' autoFocus={!prefilled} />
						<RHFError errors={errors} name='email' />
					</div>
					<div>
						<PasswordInput
							{...register('password')}
							placeholder='Password'
							autoComplete='current-password'
							autoFocus={prefilled}
						/>
						<UnderPassword error={errors.password?.message ?? refused}>
							{canReset && <ForgotPasswordLink redirectTo={getRedirectToFromSearchParams(searchParams)} />}
						</UnderPassword>
					</div>
					<StatusButton className='w-full bg-blue-600 text-white hover:bg-blue-500' status={fetcher.state} type='submit'>
						Log In
					</StatusButton>
				</form>
				<p className='mt-4 text-center text-sm'>
					Don't have an account?{' '}
					<Link to={`${routes.signup}?${searchParams.toString()}`} className='underline'>
						Sign up
					</Link>
				</p>
				<div className='mt-8 text-center'>
					<p className='text-sm text-slate-400 max-w-md mx-auto leading-relaxed'>
						Log in to your story board, where your coding agents pick up work and you accept or reject it.
					</p>
				</div>
			</div>
		</div>
	)
}

export const ErrorBoundary = GeneralErrorBoundary
