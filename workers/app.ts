import { createRequestHandler } from 'react-router'
import { flushProjectChanges } from '../app/live/notify.server'
import { handleLiveSocket, liveSocketProjectId } from '../app/live/socket.server'
import { safeEnv } from '../app/utils/localEnv.server'
import { getUser } from '../app/utils/session.server'
import { withSignedInHint } from '../app/utils/signedInHint'

declare module 'react-router' {
	export interface AppLoadContext {
		cloudflare: {
			env: Env
			ctx: ExecutionContext
		}
		/** Projects this request changed; their open boards hear once, after the response */
		liveChanges: Set<string>
	}
}

export { BoardLive } from '../app/live/BoardLive'

const requestHandler = createRequestHandler(() => import('virtual:react-router/server-build'), import.meta.env.MODE)

export default {
	async fetch(request, workerEnv, ctx) {
		const env = safeEnv(workerEnv, request, import.meta.env.DEV)
		const context = { cloudflare: { env, ctx }, liveChanges: new Set<string>() }
		const liveProjectId = liveSocketProjectId(new URL(request.url).pathname)
		if (liveProjectId !== null) return handleLiveSocket(request, context, liveProjectId)
		try {
			const response = await requestHandler(request, context)
			return withSignedInHint(request, response, async () => (await getUser(request, context)) !== null)
		} finally {
			flushProjectChanges(env, ctx, context.liveChanges)
		}
	},
} satisfies ExportedHandler<Env>
