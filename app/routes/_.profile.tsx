import { zodResolver } from '@hookform/resolvers/zod'
import { useForm } from 'react-hook-form'
import type { ActionFunctionArgs, LoaderFunctionArgs, MetaFunction } from 'react-router'
import { redirect, useFetcher, useLoaderData, useSearchParams } from 'react-router'
import { z } from 'zod'
import { ApiKeysSection, duplicateKeyNameMessage, KEY_NAME_MAX } from '~/components/ApiKeysSection'
import { RHFError } from '~/components/ErrorText'
import { GeneralErrorBoundary } from '~/components/GeneralErrorBoundary'
import { StatusButton } from '~/components/StatusButton'
import { Button } from '~/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '~/components/ui/card'
import { Input } from '~/components/ui/input'
import { Label } from '~/components/ui/label'
import { passwordService } from '~/backend/passwordService'
import { EmailSchema, PasswordSchema } from '~/types'
import { createApiKey, renameApiKey } from '~/utils/api-key-create.server'
import { getPrisma } from '~/utils/db.server'
import { deserialise, jsonToFormData } from '~/utils/deserialise'
import { normaliseEmail } from '~/utils/members.server'
import { createUserSessionAndRedirect, getUserSession, requireUser, sessionVersionOf } from '~/utils/session.server'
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
	newPassword: PasswordSchema.optional(),
})
type ProfileUpdateSchema = z.infer<typeof ProfileUpdateSchema>

const SetPasswordSchema = z.object({ newPassword: PasswordSchema })
type SetPasswordSchema = z.infer<typeof SetPasswordSchema>

const KeyNameSchema = z.string().trim().min(1, 'Name is required').max(KEY_NAME_MAX)

const ActionSchema = z.discriminatedUnion('type', [
	z.object({
		type: z.literal('updateProfile'),
		email: EmailSchema,
		currentPassword: z.string().min(1, 'Current password is required'),
		newPassword: PasswordSchema.optional(),
	}),
	z.object({
		type: z.literal('setPassword'),
		newPassword: PasswordSchema,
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
			password: true,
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
			hasPassword: dbUser.password !== '',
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

			if (parsed.type === 'createApiKey') {
				const created = await createApiKey(prisma, user.id, parsed.name)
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
					data: { password },
				})
				if (count === 0) throw new Error('This account already has a password')
				return redirect('/profile?updated=true')
			} else if (parsed.type === 'updateProfile') {
				const existingUser = await prisma.user.findUnique({
					where: { id: user.id },
				})

				if (!existingUser) {
					throw new Error('User not found')
				}

				if (existingUser.password === '') throw new Error('Set a password before changing your email')

				const isCorrectPassword = await passwordService.verifyPassword(existingUser.password, parsed.currentPassword)
				if (!isCorrectPassword) {
					throw new Error('Current password is incorrect')
				}

				const password = parsed.newPassword ? await passwordService.hashPassword(parsed.newPassword) : undefined
				const updated = await prisma.user.update({
					// Fails if the account was reset meanwhile, so this can't bring an ended session back
					where: { id: user.id, sessionVersion: existingUser.sessionVersion },
					data: { email: normaliseEmail(parsed.email), password },
				})

				// The session cookie carries the email, so refresh it after a change.
				return createUserSessionAndRedirect(updated, context, '/profile?updated=true', request)
			}

			return redirect('/profile')
		},
		request,
		context,
	)

function SetPasswordForm({ email }: { email: string }) {
	const fetcher = useFetcher()
	const {
		handleSubmit,
		register,
		formState: { errors },
	} = useForm<SetPasswordSchema>({ resolver: zodResolver(SetPasswordSchema), defaultValues: { newPassword: '' } })

	return (
		<form
			onSubmit={handleSubmit(data => fetcher.submit(jsonToFormData({ type: 'setPassword', ...data }), { method: 'post' }))}
			className='space-y-4'
		>
			<div className='space-y-2'>
				<Label htmlFor='email'>Email Address</Label>
				<Input id='email' value={email} readOnly disabled type='email' />
			</div>
			<div className='space-y-2'>
				<Label htmlFor='newPassword'>New Password</Label>
				<Input id='newPassword' {...register('newPassword')} type='password' autoComplete='new-password' />
				<RHFError errors={errors} name='newPassword' />
			</div>
			<StatusButton type='submit' status={fetcher.state}>
				Set password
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
	} = useForm<ProfileUpdateSchema>({
		resolver: zodResolver(ProfileUpdateSchema),
		defaultValues: { email, currentPassword: '', newPassword: '' },
	})

	const onSubmit = (data: ProfileUpdateSchema) => {
		fetcher.submit(jsonToFormData({ type: 'updateProfile', ...data }), { method: 'post' })
	}

	return (
		<form onSubmit={handleSubmit(onSubmit)} className='space-y-4'>
			<div className='space-y-2'>
				<Label htmlFor='email'>Email Address</Label>
				<Input id='email' {...register('email')} type='email' />
				<RHFError errors={errors} name='email' />
			</div>

			<details className='group border rounded-lg p-4'>
				<summary className='cursor-pointer list-none font-medium flex items-center justify-between'>
					<span>Change Password</span>
					<span className='text-xs text-muted-foreground'>(optional)</span>
				</summary>
				<div className='mt-4 space-y-4'>
					<div className='space-y-2'>
						<Label htmlFor='currentPassword'>Current Password</Label>
						<Input id='currentPassword' {...register('currentPassword')} type='password' />
						<RHFError errors={errors} name='currentPassword' />
					</div>

					<div className='space-y-2'>
						<Label htmlFor='newPassword'>New Password</Label>
						<Input id='newPassword' {...register('newPassword')} type='password' placeholder='Enter new password' />
						<RHFError errors={errors} name='newPassword' />
					</div>
				</div>
			</details>

			<StatusButton type='submit' status={fetcher.state}>
				Update Profile
			</StatusButton>
		</form>
	)
}

export default function ProfilePage() {
	const { user, apiKeys, mcpUrl } = useLoaderData<typeof loader>()
	const [searchParams] = useSearchParams()
	const logoutFetcher = useFetcher()

	return (
		<div className='container max-w-2xl mx-auto flex flex-col gap-6  px-4'>
			<h1 className='text-3xl font-bold'>Profile</h1>

			{/* Success Message */}
			{searchParams.get('updated') === 'true' && (
				<Card className='border-green-500'>
					<CardContent className='pt-6'>
						<p className='text-sm text-green-600'>Profile updated successfully!</p>
					</CardContent>
				</Card>
			)}

			<ApiKeysSection apiKeys={apiKeys} mcpUrl={mcpUrl} />

			{/* Profile Form */}
			<Card>
				<CardHeader>
					<CardTitle>Account Information</CardTitle>
				</CardHeader>
				<CardContent>
					{user.hasPassword ? <UpdateProfileForm email={user.email} /> : <SetPasswordForm email={user.email} />}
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
