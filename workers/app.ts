import { createRequestHandler } from 'react-router'
import { handleLiveSocket, liveSocketProjectId } from '../app/live/socket.server'
import { getUser } from '../app/utils/session.server'
import { withSignedInHint } from '../app/utils/signedInHint'

declare module 'react-router' {
	export interface AppLoadContext {
		cloudflare: {
			env: Env
			ctx: ExecutionContext
		}
	}
}

export { BoardLive } from '../app/live/BoardLive'

const requestHandler = createRequestHandler(() => import('virtual:react-router/server-build'), import.meta.env.MODE)

export default {
	async fetch(request, env, ctx) {
		const context = { cloudflare: { env, ctx } }
		const liveProjectId = liveSocketProjectId(new URL(request.url).pathname)
		if (liveProjectId !== null) return handleLiveSocket(request, context, liveProjectId)
		const response = await requestHandler(request, context)
		return withSignedInHint(request, response, async () => (await getUser(request, context)) !== null)
	},
} satisfies ExportedHandler<Env>
