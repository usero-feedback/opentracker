import type { ActionFunctionArgs, AppLoadContext } from 'react-router'
import { recordDelivery } from '~/github/connection.server'
import { readBody, readDelivery, type Delivery } from '~/github/delivery.server'
import { rememberRepo } from '~/github/repos.server'
import { githubSecret, isSigned } from '~/github/signature.server'
import { flushProjectChanges } from '~/live/notify.server'
import { contextToBackendConfig } from '~/utils/backendConfig'
import { getPrisma } from '~/utils/db.server'
import { requireGitHubDeliveryLimit, requireGitHubPostLimit } from '~/utils/rateLimit.server'
import { flushWebhooks } from '~/webhooks/deliver.server'

// Where GitHub posts a project's pushes and pull requests. The webhooks we send are in app/webhooks

const answer = (status: number, message: string) =>
	new Response(JSON.stringify({ message }), { status, headers: { 'Content-Type': 'application/json' } })

export const loader = () => answer(405, 'GitHub posts to this URL.')

export async function action({ request, params, context }: ActionFunctionArgs) {
	if (request.method !== 'POST') return answer(405, 'GitHub posts to this URL.')
	requireGitHubPostLimit(request)
	const body = await readBody(request)
	if (body === null) return answer(413, 'Too large.')

	const projectId = params.projectId ?? ''
	const connection = await getPrisma({ context }).gitHubConnection.findUnique({
		where: { projectId },
		select: { secretSalt: true },
	})
	// The same work and answer for a project that doesn't exist or has this off, so it tells nobody which
	const secret = await githubSecret(contextToBackendConfig(context).sessionSecret, projectId, connection?.secretSalt ?? '')
	const signed = await isSigned(secret, body, request.headers.get('X-Hub-Signature-256'))
	if (!signed || !connection) return answer(401, "Not signed with this project's current secret.")
	requireGitHubDeliveryLimit(projectId)

	const { secretSalt } = connection
	const event = (request.headers.get('X-GitHub-Event') ?? 'unknown').slice(0, 50)
	const refuse = async (status: number, error: string) => {
		await recordDelivery(getPrisma({ context }), projectId, secretSalt, { event, error })
		return answer(status, error)
	}
	const isJson = request.headers.get('Content-Type')?.includes('application/json') ?? false
	if (!isJson) return refuse(415, "Set the webhook's content type to application/json.")
	const delivery = readDelivery(event, body)
	if (!delivery) return refuse(400, 'Not a payload GitHub sends.')

	// GitHub gives up after 10 seconds, so the stories move after the answer
	context.cloudflare.ctx.waitUntil(run(request, context, delivery, { projectId, secretSalt, event }))
	return answer(202, 'Received.')
}

async function run(
	request: Request,
	{ cloudflare }: AppLoadContext,
	delivery: Delivery,
	{ projectId, secretSalt, event }: { projectId: string; secretSalt: string; event: string },
): Promise<void> {
	// The Worker flushes the request's own context when it answers, too early for these changes
	const context: AppLoadContext = { cloudflare, liveChanges: new Set(), webhookEvents: [] }
	const prisma = getPrisma({ context })
	let error: string | null
	try {
		if (delivery.repository) await rememberRepo(prisma, projectId, delivery.repository)
		error = await delivery.apply(prisma, projectId)
	} catch (thrown) {
		console.error(`GitHub delivery failed (projectId=${projectId}, event=${event}):`, thrown)
		error = 'Something went wrong. Redeliver it from GitHub.'
	}
	flushProjectChanges(cloudflare.env, cloudflare.ctx, context.liveChanges)
	flushWebhooks(request, context)
	await recordDelivery(prisma, projectId, secretSalt, { event, error }).catch(failure =>
		console.error(`recordDelivery failed (projectId=${projectId}):`, failure),
	)
}
