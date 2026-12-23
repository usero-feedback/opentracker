import { zodResolver } from '@hookform/resolvers/zod'
import { useForm } from 'react-hook-form'
import type { ActionFunctionArgs, LoaderFunctionArgs, MetaFunction } from 'react-router'
import { redirect, useFetcher, useLoaderData, useLocation, useSearchParams } from 'react-router'
import { z } from 'zod'
import { ApiKeysSection, duplicateKeyNameMessage, KEY_NAME_MAX } from '~/components/ApiKeysSection'
import { RHFError } from '~/components/ErrorText'
import { GeneralErrorBoundary } from '~/components/GeneralErrorBoundary'
import { NameForm, type NameAnswer } from '~/components/NameForm'
import { PasswordInput } from '~/components/PasswordInput'
import { StatusButton } from '~/components/StatusButton'
import { Button } from '~/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '~/components/ui/card'
import { Input } from '~/components/ui/input'
import { Label } from '~/components/ui/label'
import { passwordService } from '~/backend/passwordService'
import { EmailSchema, PasswordSchema } from '~/types'
import { NO_RESET } from '~/utils/accountAccess.server'
import { createApiKey, renameApiKey } from '~/utils/api-key-create.server'
import { getPrisma } from '~/utils/db.server'
import { deserialise, jsonToFormData } from '~/utils/deserialise'
import { normaliseEmail } from '~/utils/members.server'
import { PersonNameSchema } from '~/utils/person-name'
import { routes } from '~/utils/routes'
import {
	createUserSessionAndRedirect,
	getLoginRedirectString,
	getUserSession,
	requireUser,
	sessionVersionOf,
} from '~/utils/session.server'
import { showToastOnError } from '~/utils/showToastOnError'

export const meta: MetaFunction = () => {
	return [
		{ title: 'Profile · opentracker' },
		{ name: 'description', content: 'Manage your profile settings' },
		{ name: 'robots', content: 'noindex' },
	]
}

const ProfileUpdateSchema = z.object({
	email: EmailSchema,
	currentPassword: z.string().min(1, 'Current password is required'),
	// Left empty, the password stays as it is
	newPassword: z
		.string()
		.transform(value => (value === '' ? undefined : value))
		.pipe(PasswordSchema.optional()),
})
type ProfileUpdateSchema = z.infer<typeof ProfileUpdateSchema>

const SetPasswordSchema = z.object({ newPassword: PasswordSchema })
type SetPasswordSchema = z.infer<typeof SetPasswordSchema>

const ChangePasswordSchema = SetPasswordSchema.extend({ currentPassword: ProfileUpdateSchema.shape.currentPassword })
type ChangePasswordSchema = z.infer<typeof ChangePasswordSchema>

const KeyNameSchema = z.string().trim().min(1, 'Name is required').max(KEY_NAME_MAX)

const ActionSchema = z.discriminatedUnion('type', [
	z.object({
		type: z.literal('updateProfile'),
		email: EmailSchema,
		currentPassword: z.string().min(1, 'Current password is required'),
		newPassword: ProfileUpdateSchema.shape.newPassword.optional(),
	}),
	z.object({
		type: z.literal('setPassword'),
		newPassword: PasswordSchema,
	}),
	// Checked in the action, whose answer says what is wrong with it
	z.object({
		type: z.literal('setName'),
		name: z.string(),
	}),
	z.object({
		type: z.literal('createApiKey'),
		name: KeyNameSchema,
	}),
	z.object({
		type: z.literal('renameApiKey'),
		id: z.string().min(1),
		name: KeyNameSchema,
	}),
	z.object({
		type: z.literal('revokeApiKey'),
		id: z.string().min(1),
	}),
])

export const loader = async ({ request, context }: LoaderFunctionArgs) => {
	const user = await requireUser(request, context)
	const prisma = getPrisma({ context })

	const dbUser = await prisma.user.findUnique({
		where: { id: user.id },
		select: {
			id: true,
			email: true,
			name: true,
			password: true,
			googleId: true,
			createdAt: true,
			apiKeys: {
				select: { id: true, name: true, prefix: true, lastUsedAt: true, createdAt: true },
				orderBy: { createdAt: 'desc' },
			},
		},
	})

	if (!dbUser) {
		throw new Response(`User not found in database (id=${user.id})`, { status: 404 })
	}

	return {
		// The origin this page was served from, so a local or self-hosted copy never points agents at another server
		mcpUrl: `${new URL(request.url).origin}/mcp`,
		user: {
			id: dbUser.id,
			email: dbUser.email,
			name: dbUser.name,
			hasPassword: dbUser.password !== '',
			googleConnected: dbUser.googleId !== null,
			createdAt: dbUser.createdAt.toISOString(),
		},
		apiKeys: dbUser.apiKeys.map(k => ({
			id: k.id,
			name: k.name,
			prefix: k.prefix,
			lastUsedAt: k.lastUsedAt?.toISOString() ?? null,
			createdAt: k.createdAt.toISOString(),
		})),
	}
}

export const action = ({ request, context }: ActionFunctionArgs) =>
	showToastOnError(
		async () => {
			const user = await requireUser(request, context)
			const prisma = getPrisma({ context })

			const parsed = await deserialise(request, ActionSchema)

			if (parsed.type === 'setName') {
				const name = PersonNameSchema.safeParse(parsed.name)
				if (!name.success) return { nameError: name.error.issues[0].message } satisfies NameAnswer
				const savedName = name.data === '' ? null : name.data
				const sessionVersion = sessionVersionOf(await getUserSession(request, context))
				const { count } = await prisma.user.updateMany({ where: { id: user.id, sessionVersion }, data: { name: savedName } })
				if (count === 0) return redirect(getLoginRedirectString(request, routes.userProfile))
				return { savedName } satisfies NameAnswer
			} else if (parsed.type === 'createApiKey') {
				const sessionVersion = sessionVersionOf(await getUserSession(request, context))
				const created = await createApiKey(prisma, { id: user.id, sessionVersion }, parsed.name)
				if ('sessionEnded' in created) return redirect(getLoginRedirectString(request, routes.userProfile))
				if ('duplicateName' in created) return { keyNameError: duplicateKeyNameMessage(parsed.name) }
				// Plaintext goes back in the action response only; it is never stored.
				return { success: true, newApiKey: created.apiKey, newApiKeyName: parsed.name }
			} else if (parsed.type === 'renameApiKey') {
				const result = await renameApiKey(prisma, user.id, parsed.id, parsed.name)
				if ('duplicateName' in result) return { keyNameError: duplicateKeyNameMessage(parsed.name) }
				return result.renamed ? { keyRenamed: true } : { keyNameError: 'That key was revoked.' }
			} else if (parsed.type === 'revokeApiKey') {
				// userId in the where so a user can only revoke their own keys.
				await prisma.apiKey.deleteMany({ where: { id: parsed.id, userId: user.id } })
				return { success: true }
			} else if (parsed.type === 'setPassword') {
				const password = await passwordService.hashPassword(parsed.newPassword)
				const sessionVersion = sessionVersionOf(await getUserSession(request, context))
				// Only a Google-only account has none, and a session ended while this ran can't give it one
				const { count } = await prisma.user.updateMany({
					where: { id: user.id, password: '', sessionVersion },
					// Logs out every other browser; this one gets a new session below
					data: { ...NO_RESET, password, sessionVersion: { increment: 1 } },
				})
				if (count === 0) throw new Error('This account already has a password')
				const renewed = { ...user, sessionVersion: sessionVersion + 1 }
				return createUserSessionAndRedirect(renewed, context, '/profile?updated=password', request)
			} else if (parsed.type === 'updateProfile') {
				const existingUser = await prisma.user.findUnique({
					where: { id: user.id },
				})

				if (!existingUser) {
					throw new Error('User not found')
				}

				const email = normaliseEmail(parsed.email)
				// Else someone could link their own Google account, then sit on another person's address
				if (existingUser.googleId !== null && email !== existingUser.email) {
					throw new Error("This account is connected to Google, so its email can't be changed")
				}

				const isCorrectPassword = await passwordService.verifyPassword(existingUser.password, parsed.currentPassword)
				if (!isCorrectPassword) {
					throw new Error('Current password is incorrect')
				}

				const password = parsed.newPassword ? await passwordService.hashPassword(parsed.newPassword) : undefined
				const updated = await prisma.user.update({
					// Fails if the account was reset or linked meanwhile, so neither check above can be outrun
					where: { id: user.id, sessionVersion: existingUser.sessionVersion, AND: { googleId: existingUser.googleId } },
					data: { ...NO_RESET, email, password, sessionVersion: password ? { increment: 1 } : undefined },
				})

				// The session carries the email and version, so refresh it after a change.
				const saved = password ? 'password' : 'true'
				return createUserSessionAndRedirect(updated, context, `/profile?updated=${saved}`, request)
			}

			return redirect('/profile')
		},
		request,
		context,
	)

function FieldLabel({ htmlFor, aside, children }: { htmlFor: string; aside?: string; children: string }) {
	return (
		<div className='mb-2 flex items-baseline justify-between gap-3'>
			<Label htmlFor={htmlFor}>{children}</Label>
			{aside && (
				<span id={`${htmlFor}-aside`} className='text-xs text-muted-foreground'>
					{aside}
				</span>
			)}
		</div>
	)
}

function GoogleEmail({ email }: { email: string }) {
	return (
		<div className='pb-4'>
			<FieldLabel htmlFor='email' aside='From your Google account'>
				Email Address
			</FieldLabel>
			<Input
				id='email'
				name='email'
				value={email}
				readOnly
				type='email'
				autoComplete='username'
				aria-describedby='email-aside'
				className='cursor-default bg-white/5 text-muted-foreground'
			/>
		</div>
	)
}

/** For a submit before React has loaded, as is each form's method, which keeps passwords out of the address. */
function ActionType({ value }: { value: 'setPassword' | 'updateProfile' }) {
	return <input type='hidden' name='type' value={value} />
}

function SetPasswordForm({ email }: { email: string }) {
	const fetcher = useFetcher()
	const {
		handleSubmit,
		register,
		formState: { errors },
	} = useForm<SetPasswordSchema>({ resolver: zodResolver(SetPasswordSchema), defaultValues: { newPassword: '' } })

	return (
		<form
			method='post'
			onSubmit={handleSubmit(data => fetcher.submit(jsonToFormData({ type: 'setPassword', ...data }), { method: 'post' }))}
			className='space-y-2'
		>
			<ActionType value='setPassword' />
			<GoogleEmail email={email} />
			<div>
				<FieldLabel htmlFor='newPassword'>New Password</FieldLabel>
				<PasswordInput id='newPassword' {...register('newPassword')} autoComplete='new-password' />
				<RHFError errors={errors} name='newPassword' />
			</div>
			<StatusButton type='submit' status={fetcher.state}>
				Set Password
			</StatusButton>
		</form>
	)
}

function ChangePasswordForm({ email }: { email: string }) {
	const fetcher = useFetcher()
	const {
		handleSubmit,
		register,
		formState: { errors },
	} = useForm<ChangePasswordSchema>({
		resolver: zodResolver(ChangePasswordSchema),
		defaultValues: { newPassword: '', currentPassword: '' },
	})

	return (
		<form
			method='post'
			onSubmit={handleSubmit(data =>
				fetcher.submit(jsonToFormData({ type: 'updateProfile', email, ...data }), { method: 'post' }),
			)}
			className='space-y-2'
		>
			<ActionType value='updateProfile' />
			<GoogleEmail email={email} />
			<div>
				<FieldLabel htmlFor='newPassword'>New Password</FieldLabel>
				<PasswordInput id='newPassword' {...register('newPassword')} autoComplete='new-password' />
				<RHFError errors={errors} name='newPassword' />
			</div>
			<div>
				<FieldLabel htmlFor='currentPassword'>Current Password</FieldLabel>
				<PasswordInput id='currentPassword' {...register('currentPassword')} autoComplete='current-password' />
				<RHFError errors={errors} name='currentPassword' />
			</div>
			<StatusButton type='submit' status={fetcher.state}>
				Change Password
			</StatusButton>
		</form>
	)
}

function UpdateProfileForm({ email }: { email: string }) {
	const fetcher = useFetcher()
	const {
		handleSubmit,
		register,
		formState: { errors },
	} = useForm<z.input<typeof ProfileUpdateSchema>, unknown, ProfileUpdateSchema>({
		resolver: zodResolver(ProfileUpdateSchema),
		defaultValues: { email, currentPassword: '', newPassword: '' },
	})

	const onSubmit = (data: ProfileUpdateSchema) => {
		fetcher.submit(jsonToFormData({ type: 'updateProfile', ...data }), { method: 'post' })
	}

	return (
		<form method='post' onSubmit={handleSubmit(onSubmit)} className='space-y-2'>
			<ActionType value='updateProfile' />
			<div>
				<FieldLabel htmlFor='email'>Email Address</FieldLabel>
				<Input id='email' {...register('email')} defaultValue={email} type='email' autoComplete='username' />
				<RHFError errors={errors} name='email' />
			</div>

			<div>
				<FieldLabel htmlFor='newPassword' aside='(optional)'>
					New Password
				</FieldLabel>
				<PasswordInput id='newPassword' {...register('newPassword')} autoComplete='new-password' />
				<RHFError errors={errors} name='newPassword' />
			</div>

			<div>
				<FieldLabel htmlFor='currentPassword'>Current Password</FieldLabel>
				<PasswordInput id='currentPassword' {...register('currentPassword')} autoComplete='current-password' />
				<RHFError errors={errors} name='currentPassword' />
			</div>

			<StatusButton type='submit' status={fetcher.state}>
				Update Profile
			</StatusButton>
		</form>
	)
}

export default function ProfilePage() {
	const { user, apiKeys, mcpUrl } = useLoaderData<typeof loader>()
	const [searchParams] = useSearchParams()
	const updated = searchParams.get('updated')
	const logoutFetcher = useFetcher()
	const { key: visit } = useLocation()
	const AccountForm = !user.hasPassword ? SetPasswordForm : user.googleConnected ? ChangePasswordForm : UpdateProfileForm

	return (
		<div className='container max-w-2xl mx-auto flex flex-col gap-6  px-4'>
			<h1 className='text-3xl font-bold'>Profile</h1>

			{/* Success Message */}
			{(updated === 'true' || updated === 'password') && (
				<Card className='border-green-500'>
					<CardContent className='p-4 md:p-4'>
						<p className='text-sm text-green-600'>
							{updated === 'password'
								? 'Password saved, and your other browsers are logged out.'
								: 'Profile updated successfully!'}
						</p>
					</CardContent>
				</Card>
			)}

			<ApiKeysSection apiKeys={apiKeys} mcpUrl={mcpUrl} />

			<NameForm email={user.email} name={user.name} />

			{/* Profile Form */}
			<Card>
				<CardHeader>
					<CardTitle>Account Information</CardTitle>
				</CardHeader>
				<CardContent>
					{/* A save redirects here, and the new key empties the password fields */}
					<AccountForm key={visit} email={user.email} />
				</CardContent>
			</Card>

			{/* Account Meta */}
			<Card>
				<CardHeader>
					<CardTitle>Account Details</CardTitle>
				</CardHeader>
				<CardContent>
					<div className='space-y-2 text-sm'>
						<div className='flex justify-between'>
							<span className='text-muted-foreground'>Account ID:</span>
							<span className='font-mono'>{user.id}</span>
						</div>
						<div className='flex justify-between'>
							<span className='text-muted-foreground'>Member since:</span>
							{/* Fixed locale and zone so server and browser render the same text */}
							<span>
								{new Date(user.createdAt).toLocaleDateString('en-GB', {
									day: 'numeric',
									month: 'short',
									year: 'numeric',
									timeZone: 'UTC',
								})}
							</span>
						</div>
						<Button onClick={() => logoutFetcher.submit({}, { action: '/logout', method: 'post' })}>Log out</Button>
					</div>
				</CardContent>
			</Card>
		</div>
	)
}

export const ErrorBoundary = GeneralErrorBoundary
