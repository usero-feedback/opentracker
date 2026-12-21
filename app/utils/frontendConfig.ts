import hostedSiteIds from '../../hosted-site.json'
import { HOSTED_SITE } from '~/utils/seo'

export type FrontendConfig = ReturnType<typeof buildFrontendConfig>

// Our own ids apply on tracker.usero.io only. A self-hosted copy reports to nobody until its owner sets these vars.
export function buildFrontendConfig(varStore: object, hostedSite = HOSTED_SITE && !import.meta.env.DEV) {
	const environment = get('ENVIRONMENT', varStore) ?? 'dev'
	const ours = hostedSite && environment === 'prod' ? hostedSiteIds : {}
	const id = (key: keyof typeof hostedSiteIds) => get(key, varStore) ?? get(key, ours)
	return {
		environment,
		gaId: id('GOOGLE_ANALYTICS_ID'),
		cfWebAnalyticsToken: environment === 'prod' ? id('CLOUDFLARE_WEB_ANALYTICS_TOKEN') : undefined,
		useroClientId: id('USERO_CLIENT_ID'),
	}
}

// Returns undefined for unset or empty vars.
export function get(key: string, varStore: object): string | undefined {
	const value: unknown = Reflect.get(varStore, key)
	return typeof value === 'string' && value !== '' ? value : undefined
}
