/// <reference types="vitest/config" />
import { cloudflare } from '@cloudflare/vite-plugin'
import { reactRouter } from '@react-router/dev/vite'
import tailwindcss from '@tailwindcss/vite'
import { visualizer } from 'rollup-plugin-visualizer'
import { defineConfig, type Plugin, type PluginOption } from 'vite'
import tsconfigPaths from 'vite-tsconfig-paths'
import { unstable_readConfig } from 'wrangler'

// Self-hosters replace or delete this route to deploy at all, so their builds never get our privacy policy or ids.
const { routes = [] } = unstable_readConfig({ config: 'wrangler.jsonc' }, { hideWarnings: true })
const hostedSite = routes.some(route => (typeof route === 'string' ? route : route.pattern).startsWith('tracker.usero.io/'))

const PRISMA_ENGINE = '.prisma/client/query_engine_bg.wasm'

// Dev resolves packages' "browser" builds (the AWS SDK's), as wrangler's bundler does for the deployed Worker.
const browserFieldInWorker: Plugin = {
	name: 'browser-field-in-worker',
	configEnvironment(name, config) {
		if (name !== 'ssr') return
		const mainFields = ['browser', 'module', 'main']
		config.resolve = { ...config.resolve, mainFields }
		config.optimizeDeps = {
			...config.optimizeDeps,
			esbuildOptions: { ...config.optimizeDeps?.esbuildOptions, platform: 'browser', mainFields },
		}
	},
}

// Vite can't import a compiled module outside a build; without one the engine loads as Prisma does it by itself
const noStaticEngine: Plugin = {
	name: 'no-static-prisma-engine',
	apply: 'serve',
	enforce: 'pre',
	resolveId: id => (id === PRISMA_ENGINE ? '\0no-prisma-engine' : null),
	load: id => (id === '\0no-prisma-engine' ? 'export default null' : null),
}

export default defineConfig(({ command, isSsrBuild, isPreview }) => {
	// Dev runs the Worker in workerd, so Durable Objects and WebSockets work locally. No inspector, so parallel dev servers never clash.
	// The build stays a plain SSR bundle that wrangler bundles on deploy; vitest runs in Node.
	const worker: PluginOption[] =
		command === 'serve' && !isPreview && !process.env.VITEST
			? [cloudflare({ viteEnvironment: { name: 'ssr' }, inspectorPort: false }), browserFieldInWorker]
			: []
	return {
		define: { 'import.meta.env.HOSTED_SITE': JSON.stringify(hostedSite) },
		build: {
			rollupOptions: isSsrBuild
				? {
						input: './workers/app.ts',
						external: [
							'cloudflare:workers',
							'cloudflare:sockets',
							/^cloudflare:.*/, // Pattern to match all cloudflare runtime modules
							// Prisma's engine; wrangler bundles a .wasm import as a compiled module (docs/PRISMA-ENGINE-LOAD.md)
							PRISMA_ENGINE,
						],
					}
				: undefined,
		},
		plugins: [
			...worker,
			noStaticEngine,
			tailwindcss(),
			reactRouter(),
			tsconfigPaths(),
			visualizer({
				// open: true, // Automatically open the report in your browser after build
				filename: 'bundle-analysis.html', // Output file name
				gzipSize: true, // Show GZIP size
				brotliSize: true, // Show Brotli size
			}),
		],
		// Many tests run real queries in workerd, which takes longer than the 5 s default on a busy machine
		test: { testTimeout: 30_000, hookTimeout: 60_000 },
		server: {
			allowedHosts: ['.ngrok-free.app'],
			port: Number(process.env.PORT ?? 5173),
		},
	}
})
