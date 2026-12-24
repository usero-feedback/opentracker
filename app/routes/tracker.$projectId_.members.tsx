import { ArrowLeft, Check, Copy } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import type { ActionFunctionArgs, LoaderFunctionArgs, MetaFunction } from 'react-router'
import { data, Link, redirect, useFetcher, useFetchers, useLoaderData, type Fetcher } from 'react-router'
import { z } from 'zod'
import { RootErrorBoundary } from '~/components/GeneralErrorBoundary'
import { cn } from '~/lib/utils'
import { EmailSchema } from '~/types'
import { contextToBackendConfig } from '~/utils/backendConfig'
import { canManage, MEMBER_ROLES, type MemberRole } from '~/utils/board-access'
import { getPrisma } from '~/utils/db.server'
import { openBoard } from '~/utils/open-board.server'
import { deserialise, formDataToJson, jsonToFormData } from '~/utils/deserialise'
import { isEmailConfigured, sendEmailViaSES } from '~/utils/email.server'
import { inviteEmail } from '~/utils/invite-email'
import {
	changeRole,
	claimInviteEmail,
	createInvite,
	type InviteEmailVerdict,
	inviterName,
	inviteToken,
	invitePath,
	listMembers,
	listPendingInvites,
	removeMember,
	revokeInvite,
} from '~/utils/members.server'
import { projectChanged, revokeUserLater } from '~/live/notify.server'
import { nameWithEmail } from '~/utils/person-name'
import { asPerson, getLoginRedirectString, getUserSession, sessionVersionOf } from '~/utils/session.server'
import { userActor } from '~/utils/story-events.server'

export const meta: MetaFunction<typeof loader> = ({ data }) => [
	{ title: `Members · ${data?.project.name ?? 'Project'} · opentracker` },
	{ name: 'robots', content: 'noindex' },
]

async function requireMember(request: Request, context: LoaderFunctionArgs['context'], projectId: string) {
	const { user, project, access } = await openBoard(request, context, projectId, prisma =>
		prisma.project.findUnique({ where: { id: projectId }, select: { id: true, name: true, isPublic: true } }),
	)
	if (!user) throw redirect(getLoginRedirectString(request))
	// The public can see a public board, but its people are the team's business
	if (!project || access === 'public') throw new Response('Project not found', { status: 404 })
	return { user, project, role: access }
}

export const loader = async ({ params, request, context }: LoaderFunctionArgs) => {
	const { user, project, role } = await requireMember(request, context, params.projectId ?? '')
	const prisma = getPrisma({ context })
	const origin = new URL(request.url).origin
	const secret = contextToBackendConfig(context).sessionSecret
	const [members, pending] = await Promise.all([
		listMembers(prisma, project.id),
		canManage(role) ? listPendingInvites(prisma, project.id) : Promise.resolve([]),
	])
	const invites = await Promise.all(
		pending.map(async invite => ({ ...invite, link: `${origin}${invitePath(await inviteToken(secret, invite.id))}` })),
	)
	return {
		project: { id: project.id, name: project.name },
		role,
		me: user.id,
		members,
		invites,
	}
}

const RoleSchema = z.enum(MEMBER_ROLES)

const MembersAction = z.discriminatedUnion('type', [
	z.object({ type: z.literal('invite'), email: EmailSchema, role: RoleSchema }),
	z.object({ type: z.literal('resend'), inviteId: z.string() }),
	z.object({ type: z.literal('revoke'), inviteId: z.string() }),
	z.object({ type: z.literal('changeRole'), userId: z.string(), role: RoleSchema }),
	z.object({ type: z.literal('remove'), userId: z.string() }),
	z.object({ type: z.literal('leave') }),
])

/** What happened to the invite email; the link is returned either way. */
type InviteEmailOutcome = 'emailed' | 'off' | 'failed' | Exclude<InviteEmailVerdict, 'send'>

export type MembersActionData =
	| { type: 'invited'; email: string; link: string; sent: InviteEmailOutcome }
	| { type: 'done' }
	| { type: 'error'; error: string }

export const action = async ({ params, request, context }: ActionFunctionArgs) => {
	const { user, project, role } = await requireMember(request, context, params.projectId ?? '')
	const prisma = getPrisma({ context })
	let input: z.infer<typeof MembersAction>
	try {
		input = await deserialise(request, MembersAction)
	} catch {
		return data<MembersActionData>({ type: 'error', error: 'Check the email address and try again.' }, { status: 400 })
	}

	if (input.type === 'leave') {
		projectChanged(prisma, project.id, 'everything')
		const left = await removeMember(prisma, project.id, user.id, userActor(user))
		if (!left.ok) return data<MembersActionData>({ type: 'error', error: left.error }, { status: 409 })
		revokeUserLater(context, project.id, user.id)
		return redirect('/tracker?list')
	}
	if (!canManage(role)) {
		return data<MembersActionData>({ type: 'error', error: 'Only a project owner can change who is on it.' }, { status: 403 })
	}

	const secret = contextToBackendConfig(context).sessionSecret
	const origin = new URL(request.url).origin
	const sendInvite = async (email: string, inviteRole: MemberRole) => {
		const created = await createInvite(prisma, {
			projectId: project.id,
			email,
			role: inviteRole,
			invitedBy: { id: user.id, sessionVersion: sessionVersionOf(await getUserSession(request, context)) },
			secret,
		})
		if (!created.ok) return data<MembersActionData>({ type: 'error', error: created.error }, { status: 409 })
		const link = `${origin}${invitePath(created.token)}`
		const invited = (email: InviteEmailOutcome) =>
			data<MembersActionData>({ type: 'invited', email: created.invite.email, link, sent: email })
		// Sent now, in this request; the copyable link covers a slow, missing or limited mail setup
		const from = inviterName(await asPerson(user, context))
		const message = inviteEmail({ inviterName: from, projectName: project.name, role: inviteRole, url: link })
		if (!isEmailConfigured(context)) {
			await sendEmailViaSES({ to: created.invite.email, ...message }, context)
			return invited('off')
		}
		const verdict = await claimInviteEmail(prisma, user.id, created.invite.email)
		if (verdict !== 'send') return invited(verdict)
		return invited((await sendEmailViaSES({ to: created.invite.email, ...message }, context)) ? 'emailed' : 'failed')
	}

	switch (input.type) {
		case 'invite':
			return sendInvite(input.email, input.role)
		case 'resend': {
			const invite = await prisma.projectInvite.findFirst({
				where: { id: input.inviteId, projectId: project.id, acceptedAt: null },
				select: { email: true, role: true },
			})
			const inviteRole = RoleSchema.safeParse(invite?.role)
			if (!invite || !inviteRole.success)
				return data<MembersActionData>({ type: 'error', error: 'That invite is gone.' }, { status: 404 })
			return sendInvite(invite.email, inviteRole.data)
		}
		case 'revoke':
			await revokeInvite(prisma, project.id, input.inviteId)
			return data<MembersActionData>({ type: 'done' })
		case 'changeRole': {
			projectChanged(prisma, project.id, 'everything')
			const changed = await changeRole(prisma, project.id, input.userId, input.role, userActor(user))
			if (!changed.ok) return data<MembersActionData>({ type: 'error', error: changed.error }, { status: 409 })
			return data<MembersActionData>({ type: 'done' })
		}
		case 'remove': {
			projectChanged(prisma, project.id, 'everything')
			const removed = await removeMember(prisma, project.id, input.userId, userActor(user))
			if (!removed.ok) return data<MembersActionData>({ type: 'error', error: removed.error }, { status: 409 })
			revokeUserLater(context, project.id, input.userId)
			if (input.userId === user.id) return redirect('/tracker?list')
			return data<MembersActionData>({ type: 'done' })
		}
	}
}

const ROLE_LABEL: Record<MemberRole, string> = { owner: 'Owner', member: 'Member', viewer: 'Viewer' }
// Spelled out where a role is picked for someone new
const ROLE_CHOICE: Record<MemberRole, string> = {
	member: 'Member, can edit',
	viewer: 'Viewer, read only',
	owner: 'Owner, manages people',
}

const field =
	'h-10 rounded-md border border-field bg-slate-900 px-3 text-sm text-slate-100 placeholder:text-slate-500 focus:border-slate-400 focus:outline-none focus-visible:ring-2 focus-visible:ring-slate-500/40'
const quietButton =
	'inline-flex h-8 items-center gap-1.5 rounded-md px-2.5 text-xs text-slate-400 transition-colors hover:bg-slate-800 hover:text-slate-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-500 disabled:opacity-50'

// A row's actions sit under the name on phones, lined up with it, and beside it from sm up
const controls = '-ml-2 flex w-full items-center gap-1 pl-11 sm:ml-0 sm:w-auto sm:pl-0'

/** The change on its way to the server, if there is one. */
const pendingChange = ({ formData }: Fetcher): Record<string, unknown> => (formData?.has('json') ? formDataToJson(formData) : {})

function useCopy() {
	const [copied, setCopied] = useState<string | null>(null)
	const copy = async (text: string) => {
		await navigator.clipboard.writeText(text)
		setCopied(text)
		setTimeout(() => setCopied(current => (current === text ? null : current)), 1600)
	}
	return { copied, copy }
}

function Initial({ name }: { name: string }) {
	return (
		<span
			aria-hidden
			className='flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-slate-800 text-xs font-semibold uppercase text-slate-300'
		>
			{Array.from(name)[0]}
		</span>
	)
}

function ErrorLine({ fetcher }: { fetcher: ReturnType<typeof useFetcher<MembersActionData>> }) {
	if (fetcher.state !== 'idle' || fetcher.data?.type !== 'error') return null
	return (
		<p role='alert' className='mt-2 text-xs text-rose-300'>
			{fetcher.data.error}
		</p>
	)
}

function inviteNote(sent: InviteEmailOutcome, email: string): string {
	switch (sent) {
		case 'emailed':
			return `Emailed ${email}. You can also send them this link.`
		case 'off':
			return `Send ${email} this link to join.`
		case 'failed':
			return `The email didn't go out. Send ${email} this link instead.`
		case 'recent':
			return `${email} got an invite email a minute ago, so no new one. Here's the same link.`
		case 'limited':
			return `That's a lot of invite emails for now, so none went out. Send ${email} this link.`
		case 'newAccount':
			return `Invite emails start 10 minutes after you sign up. Send ${email} this link for now.`
	}
}

function InviteForm({ invites }: { invites: ReadonlyArray<{ id: string; link: string }> }) {
	const fetcher = useFetcher<MembersActionData>({ key: 'invite' })
	const [email, setEmail] = useState('')
	const [role, setRole] = useState<MemberRole>('member')
	const emailRef = useRef<HTMLInputElement>(null)
	const { copied, copy } = useCopy()
	const result = fetcher.state === 'idle' && fetcher.data?.type === 'invited' ? fetcher.data : null
	const sending = fetcher.state !== 'idle'
	const changes = useFetchers().map(pendingChange)
	const isRevoking = (id: string) => changes.some(change => change.type === 'revoke' && change.inviteId === id)
	// Gone once the invite is revoked or used
	const offered = result && invites.some(i => i.link === result.link && !isRevoking(i.id)) ? result : null

	useEffect(() => {
		if (result) {
			setEmail('')
			emailRef.current?.focus()
		}
	}, [result])

	const submit = (event: React.FormEvent) => {
		event.preventDefault()
		if (!email.trim()) return
		fetcher.submit(jsonToFormData({ type: 'invite', email: email.trim(), role }), { method: 'POST' })
	}

	return (
		<section aria-labelledby='invite-heading' className='mt-8'>
			<h2 id='invite-heading' className='text-sm font-medium text-slate-200'>
				Invite someone
			</h2>
			<form onSubmit={submit} className='mt-3 flex flex-col gap-2 sm:flex-row'>
				<label htmlFor='invite-email' className='sr-only'>
					Email
				</label>
				<input
					ref={emailRef}
					id='invite-email'
					type='email'
					required
					autoComplete='off'
					placeholder='name@example.com'
					value={email}
					onChange={e => setEmail(e.target.value)}
					className={cn(field, 'w-full min-w-0 sm:flex-1')}
				/>
				<label htmlFor='invite-role' className='sr-only'>
					Role
				</label>
				<select
					id='invite-role'
					value={role}
					onChange={e => setRole(RoleSchema.parse(e.target.value))}
					className={cn(field, 'sm:w-52')}
				>
					{(['member', 'viewer', 'owner'] as const).map(r => (
						<option key={r} value={r}>
							{ROLE_CHOICE[r]}
						</option>
					))}
				</select>
				<button
					type='submit'
					disabled={sending}
					className='h-10 rounded-md bg-slate-100 px-4 text-sm font-medium text-slate-900 transition-colors hover:bg-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-400 focus-visible:ring-offset-2 focus-visible:ring-offset-slate-950 disabled:opacity-60'
				>
					{sending ? 'Inviting...' : 'Invite'}
				</button>
			</form>
			<ErrorLine fetcher={fetcher} />

			{offered && (
				<div className='mt-4 rounded-lg border border-dashed border-emerald-500/40 bg-emerald-500/[0.06] p-3 motion-safe:animate-in motion-safe:fade-in'>
					<p aria-live='polite' className='flex items-center gap-2 text-xs text-emerald-200'>
						<span aria-hidden className='h-1.5 w-1.5 shrink-0 rounded-full bg-emerald-400' />
						<span className='min-w-0 wrap-anywhere'>{inviteNote(offered.sent, offered.email)}</span>
					</p>
					<div className='mt-2 flex items-stretch gap-2'>
						<input
							readOnly
							value={offered.link}
							aria-label={`Invite link for ${offered.email}`}
							onFocus={e => e.currentTarget.select()}
							className='h-9 min-w-0 flex-1 rounded-md border border-field bg-slate-900 px-2.5 text-xs text-slate-300 focus:border-slate-300 focus:outline-none'
						/>
						<button
							type='button'
							onClick={() => copy(offered.link)}
							className='inline-flex h-9 items-center gap-1.5 rounded-md bg-slate-100 px-3 text-xs font-medium text-slate-900 transition-colors hover:bg-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-400'
						>
							{copied === offered.link ? <Check className='h-3.5 w-3.5 text-emerald-600' /> : <Copy className='h-3.5 w-3.5' />}
							<span aria-live='polite'>{copied === offered.link ? 'Copied' : 'Copy link'}</span>
						</button>
					</div>
				</div>
			)}
		</section>
	)
}

function MemberRow({
	member,
	isMe,
	manage,
}: {
	member: { userId: string; email: string; name: string; role: MemberRole }
	isMe: boolean
	manage: boolean
}) {
	const fetcher = useFetcher<MembersActionData>()
	const [confirming, setConfirming] = useState(false)
	const pending = pendingChange(fetcher)
	const role = pending.type === 'changeRole' ? RoleSchema.catch(member.role).parse(pending.role) : member.role
	const removing = pending.type === 'remove' || pending.type === 'leave'
	const leaveLabel = isMe ? 'Leave' : 'Remove'

	if (removing) return null

	return (
		<li className='py-3'>
			<div className='flex flex-wrap items-center gap-x-3 gap-y-2'>
				<Initial name={member.name} />
				<div className='min-w-0 flex-1'>
					<p className='truncate text-sm text-slate-100'>
						{member.name}
						{isMe && <span className='ml-2 text-xs text-slate-500'>you</span>}
					</p>
					<p className='text-xs text-slate-500 wrap-anywhere'>{member.email}</p>
				</div>
				<div className={controls}>
					{manage ? (
						<>
							<label htmlFor={`role-${member.userId}`} className='sr-only'>
								Role for {nameWithEmail(member.name, member.email)}
							</label>
							<select
								id={`role-${member.userId}`}
								value={role}
								onChange={e =>
									fetcher.submit(jsonToFormData({ type: 'changeRole', userId: member.userId, role: e.target.value }), {
										method: 'POST',
									})
								}
								className='h-8 rounded-md border border-transparent bg-transparent px-2 text-xs text-slate-300 hover:border-slate-700 focus:border-slate-300 focus:outline-none focus-visible:ring-2 focus-visible:ring-slate-500/40'
							>
								{MEMBER_ROLES.map(r => (
									<option key={r} value={r}>
										{ROLE_LABEL[r]}
									</option>
								))}
							</select>
						</>
					) : (
						<span className='px-2 text-xs text-slate-400'>{ROLE_LABEL[role]}</span>
					)}
					{(manage || isMe) &&
						(confirming ? (
							<span className='flex min-w-0 items-center gap-1'>
								<button
									type='button'
									onClick={() =>
										fetcher.submit(jsonToFormData(isMe ? { type: 'leave' } : { type: 'remove', userId: member.userId }), {
											method: 'POST',
										})
									}
									className='inline-flex min-h-8 min-w-0 items-center rounded-md bg-rose-500/15 px-2.5 py-1 text-left text-xs wrap-anywhere text-rose-200 transition-colors hover:bg-rose-500/25 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-rose-400'
								>
									{isMe ? 'Leave project' : `Remove ${member.name}`}
								</button>
								<button type='button' onClick={() => setConfirming(false)} className={quietButton}>
									Cancel
								</button>
							</span>
						) : (
							<button type='button' onClick={() => setConfirming(true)} className={quietButton}>
								{leaveLabel}
							</button>
						))}
				</div>
			</div>
			<ErrorLine fetcher={fetcher} />
		</li>
	)
}

function InviteRow({
	invite,
}: {
	invite: { id: string; email: string; role: MemberRole; expiresAt: Date | string; link: string }
}) {
	const fetcher = useFetcher<MembersActionData>()
	const { copied, copy } = useCopy()
	const expires = new Date(invite.expiresAt)
	const expired = expires.getTime() <= Date.now()
	const busy = fetcher.state !== 'idle'
	if (pendingChange(fetcher).type === 'revoke') return null

	return (
		<li className='py-3'>
			<div className='flex flex-wrap items-center gap-x-3 gap-y-2'>
				<span
					aria-hidden
					className='flex h-8 w-8 shrink-0 items-center justify-center rounded-full border border-dashed border-slate-700'
				/>
				<div className='min-w-0 flex-1'>
					<p className='text-sm text-slate-200 wrap-anywhere'>{invite.email}</p>
					<p className={cn('text-xs', expired ? 'text-amber-300/80' : 'text-slate-500')}>
						{ROLE_LABEL[invite.role]},{' '}
						{expired
							? 'link expired'
							: `link works until ${expires.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' })}`}
					</p>
				</div>
				<div className={controls}>
					{expired ? (
						<button
							type='button'
							disabled={busy}
							onClick={() => fetcher.submit(jsonToFormData({ type: 'resend', inviteId: invite.id }), { method: 'POST' })}
							className={quietButton}
						>
							Send again
						</button>
					) : (
						<button type='button' onClick={() => copy(invite.link)} className={quietButton}>
							{copied === invite.link ? <Check className='h-3.5 w-3.5 text-emerald-400' /> : <Copy className='h-3.5 w-3.5' />}
							<span aria-live='polite'>{copied === invite.link ? 'Copied' : 'Copy link'}</span>
						</button>
					)}
					<button
						type='button'
						disabled={busy}
						onClick={() => fetcher.submit(jsonToFormData({ type: 'revoke', inviteId: invite.id }), { method: 'POST' })}
						className={quietButton}
						aria-label={`Revoke invite for ${invite.email}`}
					>
						Revoke
					</button>
				</div>
			</div>
			<ErrorLine fetcher={fetcher} />
		</li>
	)
}

export default function Members() {
	const { project, role, me, members, invites } = useLoaderData<typeof loader>()
	const manage = canManage(role)

	return (
		<div className="min-h-screen bg-slate-950 text-slate-200 font-['JetBrains_Mono',_'SF_Mono',_'Fira_Code',_monospace]">
			<main className='mx-auto max-w-2xl px-4 pb-24 pt-6 sm:px-6 sm:pt-10'>
				<Link
					to={`/tracker/${project.id}`}
					className='inline-flex max-w-full items-center gap-2 rounded-md py-1 pr-2 text-sm text-slate-400 transition-colors hover:text-slate-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-500'
				>
					<ArrowLeft className='h-4 w-4 shrink-0' />
					<span className='truncate'>{project.name}</span>
				</Link>
				<h1 className='mt-6 text-2xl font-semibold tracking-tight text-slate-50'>Members</h1>

				{manage && <InviteForm invites={invites} />}

				<section aria-labelledby='people-heading' className='mt-10'>
					<h2 id='people-heading' className='text-sm font-medium text-slate-200'>
						People <span className='text-slate-500'>{members.length}</span>
					</h2>
					<ul className='mt-1 divide-y divide-slate-800/80'>
						{members.map(member => (
							<MemberRow key={member.userId} member={member} isMe={member.userId === me} manage={manage} />
						))}
					</ul>
				</section>

				{manage && invites.length > 0 && (
					<section aria-labelledby='invited-heading' className='mt-10'>
						<h2 id='invited-heading' className='text-sm font-medium text-slate-200'>
							Invited <span className='text-slate-500'>{invites.length}</span>
						</h2>
						<ul className='mt-1 divide-y divide-slate-800/80'>
							{invites.map(invite => (
								<InviteRow key={invite.id} invite={invite} />
							))}
						</ul>
					</section>
				)}
			</main>
		</div>
	)
}

export const ErrorBoundary = RootErrorBoundary
