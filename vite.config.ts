/// <reference types="vitest/config" />
import { cloudflare } from '@cloudflare/vite-plugin'
import { reactRouter } from '@react-router/dev/vite'
import tailwindcss from '@tailwindcss/vite'
import { visualizer } from 'rollup-plugin-visualizer'
import { defineConfig, type Plugin, type PluginOption } from 'vite'
import tsconfigPaths from 'vite-tsconfig-paths'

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

export default defineConfig(({ command, isSsrBuild, isPreview }) => {
	// Dev runs the Worker in workerd, so Durable Objects and WebSockets work locally. No inspector, so parallel dev servers never clash.
	// The build stays a plain SSR bundle that wrangler bundles on deploy; vitest runs in Node.
	const worker: PluginOption[] =
		command === 'serve' && !isPreview && !process.env.VITEST
			? [cloudflare({ viteEnvironment: { name: 'ssr' }, inspectorPort: false }), browserFieldInWorker]
			: []
	return {
		build: {
			rollupOptions: isSsrBuild
				? {
						input: './workers/app.ts',
						external: [
							'cloudflare:workers',
							'cloudflare:sockets',
							/^cloudflare:.*/, // Pattern to match all cloudflare runtime modules
						],
					}
				: undefined,
		},
		plugins: [
			...worker,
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
