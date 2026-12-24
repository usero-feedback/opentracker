import { ActionFunction, ActionFunctionArgs, type ClientActionFunctionArgs } from 'react-router'
import { sentComments } from '~/components/tracker/sent-comments'
import { earlyBoards } from '~/live/early-boards'
import { logout } from '~/utils/session.server'
import { GeneralErrorBoundary } from '~/components/GeneralErrorBoundary'

// have to use action instead of loader here because a weird double-redirect bug breaks logout from routes not /
export const action: ActionFunction = async ({ request, context }: ActionFunctionArgs) => logout(request, context)

export const clientAction = async ({ serverAction }: ClientActionFunctionArgs) => {
	if (!(await sentComments.leave())) return null
	earlyBoards.signedOut()
	try {
		return await serverAction()
	} finally {
		earlyBoards.signedOut()
	}
}

export const ErrorBoundary = GeneralErrorBoundary
