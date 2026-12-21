import { redirect, type LoaderFunctionArgs } from 'react-router'
import { RootErrorBoundary } from '~/components/GeneralErrorBoundary'
import { getPrisma } from '~/utils/db.server'
import { pivotalIdArg } from '~/utils/pivotal-id'
import { findPivotalStory } from '~/utils/pivotal-id.server'
import { requireUser } from '~/utils/session.server'

// An old Pivotal id, from a commit or a document, to the story it became. Members only: a public board doesn't answer to it either
export const loader = async ({ params, request, context }: LoaderFunctionArgs) => {
	const user = await requireUser(request, context)
	const id = pivotalIdArg.safeParse(params.id)
	const story = id.success ? await findPivotalStory(getPrisma({ context }), user.id, id.data) : null
	if (!story) throw new Response('Story not found', { status: 404 })
	throw redirect(`/tracker/${story.projectId}?story=${story.number}`)
}

// The loader always leaves, but only a route with a page shows the error page
export default function PivotalStory() {
	return null
}

export const ErrorBoundary = RootErrorBoundary
