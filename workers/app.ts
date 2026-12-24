import { PrismaClient } from '@prisma/client'
import { createRequestHandler, type AppLoadContext } from 'react-router'
import prismaEngineModule from '.prisma/client/query_engine_bg.wasm'
import { flushProjectChanges } from '../app/live/announce.server'
import type { LiveChanges } from '../app/live/notify.server'
import { handleLiveSocket, liveSocketProjectId } from '../app/live/socket.server'
import { refuseCrossSitePost } from '../app/utils/crossSite.server'
import { get } from '../app/utils/frontendConfig'
import { safeEnv } from '../app/utils/localEnv.server'
import { startPrismaEngine } from '../app/utils/prismaEngine.server'
import { forwardConsoleErrors, logErrorsInFull } from '../app/utils/sentryUtils'
import { getUser } from '../app/utils/session.server'
import { withSignedInHint } from '../app/utils/signedInHint'
import { flushWebhooks } from '../app/webhooks/deliver.server'
import type { QueuedEvent } from '../app/webhooks/queue.server'

declare module 'react-router' {
	export interface AppLoadContext {
		cloudflare: {
			env: Env
			ctx: ExecutionContext
		}
		/** What this request changed; the projects' open boards hear once, after the response */
		liveChanges: LiveChanges
		/** What this request changed, sent to the projects' webhooks after the response */
		webhookEvents: QueuedEvent[]
	}
}

export { BoardLive } from '../app/live/BoardLive'

logErrorsInFull()

// At startup, so no request owns Prisma's shared engine load: a cancelled one would break this isolate for good (docs/PRISMA-ENGINE-LOAD.md)
if (prismaEngineModule) startPrismaEngine(PrismaClient, prismaEngineModule)

const requestHandler = createRequestHandler(() => import('virtual:react-router/server-build'), import.meta.env.MODE)

export default {
	async fetch(request, workerEnv, ctx) {
		const env = safeEnv(workerEnv, request, import.meta.env.DEV)
		const sentryDsn = get('SENTRY_DSN', env)
		if (sentryDsn) forwardConsoleErrors(sentryDsn)
		const context: AppLoadContext = { cloudflare: { env, ctx }, liveChanges: new Map(), webhookEvents: [] }
		const liveProjectId = liveSocketProjectId(new URL(request.url).pathname)
		if (liveProjectId !== null) return handleLiveSocket(request, context, liveProjectId)
		const refused = refuseCrossSitePost(request)
		if (refused) return refused
		try {
			const response = await requestHandler(request, context)
			return withSignedInHint(request, response, async () => (await getUser(request, context)) !== null)
		} finally {
			flushProjectChanges(context)
			flushWebhooks(request, context)
		}
	},
} satisfies ExportedHandler<Env>
