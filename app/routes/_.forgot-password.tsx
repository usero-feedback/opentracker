import { zodResolver } from '@hookform/resolvers/zod'
import { useEffect, useRef, useState } from 'react'
import { useForm } from 'react-hook-form'
import {
	data,
	Link,
	useActionData,
	useFetcher,
	useSearchParams,
	type ActionFunctionArgs,
	type LoaderFunctionArgs,
	type MetaFunction,
} from 'react-router'
import { z } from 'zod'
import { RHFError } from '~/components/ErrorText'
import { GeneralErrorBoundary } from '~/components/GeneralErrorBoundary'
import { StatusButton } from '~/components/StatusButton'
import { Input } from '~/components/ui/input'
import { EmailSchema, getRedirectToFromSearchParams } from '~/types'
import { contextToBackendConfig } from '~/utils/backendConfig'
import { getPrisma } from '~/utils/db.server'
import { deserialise, jsonToFormData } from '~/utils/deserialise'
import { normaliseEmail } from '~/utils/members.server'
import {
	claimResetEmail,
	privatePageHeaders,
	rememberDestination,
	requirePasswordReset,
	sendResetEmail,
} from '~/utils/passwordReset.server'
import { authRateLimitResponse, clientIp } from '~/utils/rateLimit.server'
import { routes } from '~/utils/routes'
import { showToastOnError } from '~/utils/showToastOnError'

const AskRequest = z.object({ email: EmailSchema })
type AskRequest = z.infer<typeof AskRequest>

export const meta: MetaFunction = () => [{ title: 'Forgot password · opentracker' }, { name: 'robots', content: 'noindex' }]

export const headers = () => privatePageHeaders

export const loader = ({ context }: LoaderFunctionArgs) => {
	requirePasswordReset(context)
	return null
}

export const action = async ({ request, context }: ActionFunctionArgs) => {
	requirePasswordReset(context)
	const limited = await authRateLimitResponse(request, context, 'reset')
	if (limited) return limited
	return showToastOnError(
		async () => {
			const email = normaliseEmail((await deserialise(request, AskRequest)).email)
			const claimed = await claimResetEmail(getPrisma({ context }), {
				email,
				ip: clientIp(request),
				secret: contextToBackendConfig(context).sessionSecret,
			})
			if (claimed.verdict === 'limited') throw new Error('Too many reset requests. Use the newest email, or try again later.')
			if (claimed.verdict === 'send') context.cloudflare.ctx.waitUntil(sendResetEmail(email, claimed, request, context))
			const redirectTo = getRedirectToFromSearchParams(new URL(request.url).searchParams)
			return data({ asked: true }, { headers: { 'Set-Cookie': await rememberDestination(redirectTo, context) } })
		},
		request,
		context,
	)
}

export default function ForgotPassword() {
	const fetcher = useFetcher<{ asked?: boolean }>()
	const nativeAnswer = useActionData<{ asked?: boolean }>()
	const answer = fetcher.data ?? nativeAnswer
	const [searchParams] = useSearchParams()
	// The answer they went back from to fix a typo; the next one shows again
	const [dismissed, setDismissed] = useState<unknown>()
	const {
		getValues,
		handleSubmit,
		register,
		formState: { errors },
	} = useForm<AskRequest>({ resolver: zodResolver(AskRequest), defaultValues: { email: '' } })

	return (
		<div className='container mx-auto flex flex-col justify-center px-4 pb-32 pt-20'>
			<div className='mx-auto w-full max-w-sm'>
				{answer?.asked && answer !== dismissed ? (
					<Asked email={getValues('email')} onChange={() => setDismissed(answer)} />
				) : (
					<>
						<h1 className='text-center text-3xl font-semibold tracking-tight text-slate-50'>Forgot password</h1>
						{/* The method makes it work when submitted before React has loaded */}
						<form
							method='post'
							className='mt-8'
							onSubmit={handleSubmit(values => fetcher.submit(jsonToFormData(values), { method: 'post' }))}
						>
							<Input {...register('email')} placeholder='Email' type='email' autoComplete='username' autoFocus />
							<RHFError errors={errors} name='email' />
							<StatusButton
								className='w-full bg-blue-600 text-white hover:bg-blue-500'
								status={fetcher.state}
								disabled={fetcher.state !== 'idle'}
								type='submit'
							>
								Email me a link
							</StatusButton>
						</form>
						<p className='mt-4 text-center text-sm'>
							<Link to={`${routes.login}?${searchParams.toString()}`} className='text-slate-300 underline hover:text-slate-50'>
								Back to log in
							</Link>
						</p>
					</>
				)}
			</div>
		</div>
	)
}

/** Says the same for every address, so it can only offer a way to fix a typo. */
function Asked({ email, onChange }: { email: string; onChange: () => void }) {
	const heading = useRef<HTMLHeadingElement>(null)
	// The field that had focus is gone; this also reads the new page out
	useEffect(() => heading.current?.focus(), [])

	return (
		<div className='text-center'>
			<h1 ref={heading} tabIndex={-1} className='text-3xl font-semibold tracking-tight text-slate-50 outline-none'>
				Check your email
			</h1>
			<p className='mt-3 text-balance text-sm leading-relaxed text-slate-300'>
				If <span className='font-medium text-slate-50 [overflow-wrap:anywhere]'>{email || 'that address'}</span> has an account, a
				link to set a new password is on its way.
			</p>
			<p className='mt-8 text-sm'>
				Wrong address?{' '}
				<button type='button' onClick={onChange} className='underline'>
					Change it
				</button>
			</p>
		</div>
	)
}

export const ErrorBoundary = GeneralErrorBoundary
