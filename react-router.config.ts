import type { Config } from '@react-router/dev/config'

export default {
	ssr: true,
	// Looked up as needed, a page's first save with the connection down can swap it for the error page, typed edits and all
	routeDiscovery: { mode: 'initial' },
	future: {
		// The Cloudflare Vite plugin runs dev in workerd and needs this; the production build keeps its plain SSR bundle.
		unstable_viteEnvironmentApi: process.argv[2] === 'dev',
		// Scans every route's imports at dev startup, so a cold first page load never hits a mid-load dependency re-optimise.
		unstable_optimizeDeps: true,
	},
} satisfies Config
