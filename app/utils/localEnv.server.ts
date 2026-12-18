// Keys for services that reach real people, quotas or money; every consumer is already off when its key is unset
const SERVER_KEYS = [
	'SENTRY_DSN',
	'SES_AWS_ACCESS_KEY_ID',
	'SES_AWS_SECRET_ACCESS_KEY',
	'GOOGLE_ANALYTICS_API_SECRET',
	'STRIPE_SECRET_KEY',
	'STRIPE_WEBHOOK_SECRET',
]
// Public ids in the page. Kept for a locally run build, because prerendering bakes them into the deployed HTML that way
const BROWSER_TAG_KEYS = ['GOOGLE_ANALYTICS_ID', 'CLOUDFLARE_WEB_ANALYTICS_TOKEN']

/** The env without outside services when running locally, whatever .dev.vars holds. */
export function safeEnv<E extends object>(env: E, request: Request, isDevServer: boolean): E {
	// Cloudflare puts cf-ray on every request; local workerd never does
	if (!isDevServer && request.headers.has('cf-ray')) return env
	const local = { ...env }
	for (const key of isDevServer ? [...SERVER_KEYS, ...BROWSER_TAG_KEYS] : SERVER_KEYS) Reflect.deleteProperty(local, key)
	return local
}
