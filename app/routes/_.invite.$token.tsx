import type { LoaderFunctionArgs, MetaFunction } from 'react-router'
import { Form, Link, redirect, useLoaderData } from 'react-router'
import { GeneralErrorBoundary } from '~/components/GeneralErrorBoundary'
import { getPrisma } from '~/utils/db.server'
import { acceptInvite, findInvite, invitePath } from '~/utils/members.server'
import { routes } from '~/utils/routes'
import { getUser } from '~/utils/session.server'

export const meta: MetaFunction = () => [{ title: 'Invite · opentracker' }, { name: 'robots', content: 'noindex' }]

type InviteState =
	| { status: 'notFound'; signedIn: boolean }
	| { status: 'expired'; inviterName: string; projectName: string }
	| { status: 'used'; email: string; projectName: string; signedIn: boolean }
	| { status: 'wrongEmail'; email: string; signedInAs: string; projectName: string; logoutAction: string }

// Opening the link is accepting it: a signed-in invitee joins and lands on the board
export const loader = async ({ params, request, context }: LoaderFunctionArgs): Promise<InviteState> => {
	const token = params.token ?? ''
	const prisma = getPrisma({ context })
	const user = await getUser(request, context)

	if (!user) {
		const invite = await findInvite(prisma, token)
		if (!invite) return { status: 'notFound', signedIn: false }
		if (invite.acceptedAt) return { status: 'used', email: invite.email, projectName: invite.projectName, signedIn: false }
		if (invite.expiresAt <= new Date()) {
			return { status: 'expired', inviterName: invite.inviterName, projectName: invite.projectName }
		}
		const hasAccount = (await prisma.user.findUnique({ where: { email: invite.email }, select: { id: true } })) !== null
		const search = new URLSearchParams({ email: invite.email, redirectTo: invitePath(token) })
		throw redirect(`${hasAccount ? routes.login : routes.signup}?${search.toString()}`)
	}

	const result = await acceptInvite(prisma, token, user)
	switch (result.status) {
		case 'joined':
		case 'alreadyMember':
			throw redirect(routes.trackerProject(result.projectId))
		case 'notFound':
			return { status: 'notFound', signedIn: true }
		case 'used':
			return { status: 'used', email: result.invite.email, projectName: result.invite.projectName, signedIn: true }
		case 'expired':
			return { status: 'expired', inviterName: result.invite.inviterName, projectName: result.invite.projectName }
		case 'wrongEmail':
			return {
				status: 'wrongEmail',
				email: result.invite.email,
				signedInAs: user.email,
				projectName: result.invite.projectName,
				logoutAction: `/logout?${new URLSearchParams({ redirectTo: invitePath(token) }).toString()}`,
			}
	}
}

const primary =
	'inline-flex h-10 items-center justify-center rounded-md bg-slate-100 px-4 text-sm font-medium text-slate-900 transition-colors hover:bg-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-400 focus-visible:ring-offset-2 focus-visible:ring-offset-slate-950'

function Message({ title, children, action }: { title: string; children: React.ReactNode; action: React.ReactNode }) {
	return (
		<div className='container mx-auto flex flex-col px-4 pb-32 pt-20'>
			<div className='mx-auto w-full max-w-md'>
				<h1 className='text-2xl font-semibold text-slate-50'>{title}</h1>
				<p className='mt-3 text-sm leading-relaxed text-slate-300'>{children}</p>
				<div className='mt-8'>{action}</div>
			</div>
		</div>
	)
}

export default function Invite() {
	const state = useLoaderData<typeof loader>()
	switch (state.status) {
		case 'notFound':
			return (
				<Message
					title="This invite link doesn't work"
					action={
						<Link to={state.signedIn ? '/tracker?list' : routes.login} className={primary}>
							{state.signedIn ? 'Your projects' : 'Log in'}
						</Link>
					}
				>
					It was revoked or replaced by a newer one. Ask whoever invited you for a new link.
				</Message>
			)
		case 'expired':
			return (
				<Message
					title='This invite has expired'
					action={
						<Link to='/tracker?list' className={primary}>
							Your projects
						</Link>
					}
				>
					Ask {state.inviterName} to send you a new invite to {state.projectName}.
				</Message>
			)
		case 'used':
			return (
				<Message
					title='This invite was already used'
					action={
						<Link to={state.signedIn ? '/tracker?list' : routes.login} className={primary}>
							{state.signedIn ? 'Your projects' : 'Log in'}
						</Link>
					}
				>
					If you joined {state.projectName} with it, log in as {state.email} to open the project.
				</Message>
			)
		case 'wrongEmail':
			return (
				<Message
					title={`This invite is for ${state.email}`}
					action={
						<Form method='post' action={state.logoutAction}>
							<button type='submit' className={primary}>
								Log out and switch account
							</button>
						</Form>
					}
				>
					You're logged in as {state.signedInAs}. Log in as {state.email} to join {state.projectName}.
				</Message>
			)
	}
}

export const ErrorBoundary = GeneralErrorBoundary
