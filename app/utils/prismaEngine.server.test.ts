import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import type { Prisma } from '@prisma/client'
import type { GetPrismaClientConfig } from '@prisma/client/runtime/library'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
	prismaClientOptions,
	prismaEngineWarmup,
	reportPrismaEngineWarmup,
	resetPrismaEngineForTests,
	startPrismaEngine,
	withStaticEngine,
} from '~/utils/prismaEngine.server'

// The Workers build of the client (what workerd resolves `@prisma/client` to); it ships only a CommonJS entry.
const nodeRequire = createRequire(import.meta.url)
const wasmClient: typeof import('@prisma/client/wasm') = nodeRequire('@prisma/client/wasm')

const fakeModule = {} as WebAssembly.Module
const stockGetter = () => Promise.reject(new Error('stock dynamic import used'))
const getRuntime = () => Promise.reject(new Error('not called in these tests'))
const baseConfig = { engineWasm: { getRuntime, getQueryEngineWasmModule: stockGetter } } as unknown as GetPrismaClientConfig

// Mimics Prisma's order: load the engine, then connect the adapter.
class AdapterConnectingClient {
	constructor(private readonly options: Prisma.PrismaClientOptions) {}
	async $connect(): Promise<void> {
		await this.options.adapter?.connect()
	}
}

afterEach(() => {
	resetPrismaEngineForTests()
	vi.restoreAllMocks()
})

describe('withStaticEngine', () => {
	it('leaves the config alone until the Worker registers the engine module (dev server, vitest)', () => {
		expect(withStaticEngine(baseConfig)).toBe(baseConfig)
	})

	it('serves the registered module instead of the dynamic import, keeping the runtime', async () => {
		startPrismaEngine(AdapterConnectingClient, fakeModule)
		const config = withStaticEngine(baseConfig)
		expect(config.engineWasm?.getRuntime).toBe(getRuntime)
		await expect(config.engineWasm?.getQueryEngineWasmModule()).resolves.toBe(fakeModule)
		expect(withStaticEngine(config)).toBe(config)
		expect(baseConfig.engineWasm?.getQueryEngineWasmModule).toBe(stockGetter)
	})

	it('leaves a config without a wasm engine alone', () => {
		startPrismaEngine(AdapterConnectingClient, fakeModule)
		const nodeConfig = {} as GetPrismaClientConfig
		expect(withStaticEngine(nodeConfig)).toBe(nodeConfig)
	})
})

describe('startPrismaEngine', () => {
	it('treats the warm-up adapter refusing to connect as a loaded engine', async () => {
		const error = vi.spyOn(console, 'error').mockImplementation(() => {})
		startPrismaEngine(AdapterConnectingClient, fakeModule)
		await expect(prismaEngineWarmup()).resolves.toEqual({ status: 'ready' })
		reportPrismaEngineWarmup()
		expect(error).not.toHaveBeenCalled()
	})

	it('records a failed load and reports the real error once, without retrying in a loop', async () => {
		const error = vi.spyOn(console, 'error').mockImplementation(() => {})
		const boom = new Error('WebAssembly.Instance(): out of memory')
		let connects = 0
		class FailingClient {
			async $connect(): Promise<void> {
				connects++
				throw boom
			}
		}
		startPrismaEngine(FailingClient, fakeModule)
		await expect(prismaEngineWarmup()).resolves.toEqual({ status: 'failed', error: boom })
		reportPrismaEngineWarmup()
		reportPrismaEngineWarmup()
		expect(error).toHaveBeenCalledTimes(1)
		expect(String(error.mock.calls[0]?.[0])).toContain('out of memory')
		expect(connects).toBe(1)
		// Queries still get the static module, so the first request loads the engine itself.
		await expect(withStaticEngine(baseConfig).engineWasm?.getQueryEngineWasmModule()).resolves.toBe(fakeModule)
	})

	it('never throws from the global scope, even when the client constructor throws', async () => {
		vi.spyOn(console, 'error').mockImplementation(() => {})
		class ThrowingClient {
			constructor() {
				throw new Error('invalid adapter')
			}
			async $connect(): Promise<void> {}
		}
		expect(() => startPrismaEngine(ThrowingClient, fakeModule)).not.toThrow()
		const result = await prismaEngineWarmup()
		expect(result.status).toBe('failed')
	})

	it('loads the real Prisma wasm engine through the static module (drift guard for a Prisma bump)', async () => {
		// In Node the stock loader's `import('./query_engine_bg.wasm')` cannot load, so "ready" means our module was used.
		const module = new WebAssembly.Module(readFileSync(nodeRequire.resolve('.prisma/client/query_engine_bg.wasm')))
		startPrismaEngine(wasmClient.PrismaClient, module)
		await expect(prismaEngineWarmup()).resolves.toEqual({ status: 'ready' })
	})
})

describe('prismaClientOptions', () => {
	it('passes the adapter and the static-engine override', () => {
		const adapter = {
			provider: 'sqlite',
			adapterName: '@prisma/adapter-d1',
			connect: () => Promise.reject(new Error('unused')),
		} as const
		const options = prismaClientOptions(adapter)
		expect(options.adapter).toBe(adapter)
		expect(options).toHaveProperty('__internal.configOverride', withStaticEngine)
	})
})
