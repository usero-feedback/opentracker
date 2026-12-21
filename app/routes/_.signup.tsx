import { zodResolver } from '@hookform/resolvers/zod'
import { Eye, EyeOff } from 'lucide-react'
import { useState } from 'react'
import { useForm } from 'react-hook-form'
import {
	Link,
	useFetcher,
	redirect,
	useLoaderData,
	useSearchParams,
	type ActionFunctionArgs,
	type LoaderFunctionArgs,
	type MetaFunction,
} from 'react-router'
import { z } from 'zod'
import { passwordService } from '~/backend/passwordService'
import { RHFError } from '~/components/ErrorText'
import { GeneralErrorBoundary } from '~/components/GeneralErrorBoundary'
import { GoogleSignInLink } from '~/components/GoogleSignInLink'
import { StatusButton } from '~/components/StatusButton'
import { Input } from '~/components/ui/input'
import { useToast } from '~/hooks/use-toast'
import { EmailSchema, getRedirectToFromSearchParams, PasswordSchema } from '~/types'
import { trackEvent } from '~/utils/events.server'
import { getPrisma } from '~/utils/db.server'
import { deserialise, jsonToFormData } from '~/utils/deserialise'
import { googleConfig } from '~/utils/google.server'
import { inviteForRedirect, normaliseEmail } from '~/utils/members.server'
import { authRateLimitResponse } from '~/utils/rateLimit.server'
import { pageMeta } from '~/utils/seo'
import { routes } from '~/utils/routes'
import { createUserSessionAndRedirect, getRedirectToFromRequest } from '~/utils/session.server'
import { showToastOnError } from '~/utils/showToastOnError'
import { isNullOrUndefined } from '~/utils/typecheck'

const SubmitAuthRequest = z.object({
	email: EmailSchema,
	password: PasswordSchema,
	// Honeypot: hidden from people, filled in by bots.
	website: z.string().optional(),
})
type SubmitAuthRequest = z.infer<typeof SubmitAuthRequest>

export const meta: MetaFunction = () =>
	pageMeta({
		title: 'Sign up · opentracker',
		description: 'Create a free opentracker account. The story board your coding agents work from.',
		path: '/signup',
		noindex: true,
	})

export const loader = async ({ request, context }: LoaderFunctionArgs) => ({
	invite: await inviteForRedirect(getPrisma({ context }), getRedirectToFromSearchParams(new URL(request.url).searchParams)),
	google: googleConfig(context) !== null,
})

export const action = async ({ request, context }: ActionFunctionArgs) => {
	const limited = await authRateLimitResponse(request, context, 'signup')
	if (limited) return limited
	return showToastOnError(
		async () => {
			const prisma = getPrisma({ context })
			const redirectTo = getRedirectToFromRequest(request)

			const parsed = await deserialise(request, SubmitAuthRequest)
			if (parsed.website) return redirect(redirectTo)
			// Stored lowercase, so invites and logins match whatever case is typed
			const email = normaliseEmail(parsed.email)
			const existingUser = await prisma.user.findUnique({
				where: { email },
			})
			if (!isNullOrUndefined(existingUser)) {
				throw new Error(`Email already registered`)
			}
			const hashedPassword = await passwordService.hashPassword(parsed.password)
			const newUser = await prisma.user.create({
				data: {
					password: hashedPassword,
					email,
				},
			})

			// Track signup event (non-blocking, uses waitUntil)
			trackEvent('sign_up', { method: 'email', email: newUser.email, userId: newUser.id }, request, context)

			return createUserSessionAndRedirect(newUser, context, redirectTo, request)
		},
		request,
		context,
	)
}

export default function Component() {
	const fetcher = useFetcher()
	const { toast } = useToast()
	const [searchParams] = useSearchParams()
	const { invite, google } = useLoaderData<typeof loader>()
	const prefillEmail = invite?.email ?? ''
	const prefilled = prefillEmail !== ''
	const [showPassword, setShowPassword] = useState(false)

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
				<h1 className='text-3xl font-semibold tracking-tight text-slate-50'>Sign up</h1>
				{invite && (
					<p className='mt-3 text-sm text-slate-300'>
						{invite.inviterName} invited you to {invite.projectName}.
					</p>
				)}
			</div>
			<div className='mx-auto mt-8 min-w-full max-w-sm sm:min-w-[368px]'>
				<form onSubmit={handleSubmit(onSubmit)}>
					<div>
						<Input {...register('email')} placeholder='Email' type='email' autoFocus={!prefilled} />
						<RHFError errors={errors} name='email' />
					</div>
					<div>
						<div className='relative'>
							<Input
								{...register('password')}
								placeholder='Password'
								type={showPassword ? 'text' : 'password'}
								autoFocus={prefilled}
							/>
							<button
								type='button'
								onClick={() => setShowPassword(!showPassword)}
								className='absolute right-3 top-1/2 -translate-y-1/2 p-2 text-slate-400 hover:text-slate-200'
								aria-label={showPassword ? 'Hide password' : 'Show password'}
							>
								{showPassword ? <EyeOff className='h-4 w-4' /> : <Eye className='h-4 w-4' />}
							</button>
						</div>
						<RHFError errors={errors} name='password' />
					</div>
					<div className='absolute -left-[9999px]' aria-hidden='true'>
						<input {...register('website')} type='text' tabIndex={-1} autoComplete='off' />
					</div>
					<StatusButton className='w-full bg-blue-600 text-white hover:bg-blue-500' status={fetcher.state} type='submit'>
						Create Account
					</StatusButton>
				</form>
				{google && <GoogleSignInLink />}
				<p className='mt-4 text-center text-sm'>
					Already have an account?{' '}
					<Link to={`${routes.login}?${searchParams.toString()}`} className='underline'>
						Login
					</Link>
				</p>
				<div className='mt-8 text-center'>
					<p className='text-sm text-slate-400 max-w-md mx-auto leading-relaxed'>
						A free, open source story board your coding agents work from, with an MCP server built in.
					</p>
				</div>
			</div>
		</div>
	)
}

export const ErrorBoundary = GeneralErrorBoundary
