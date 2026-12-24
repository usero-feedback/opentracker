import type { Prisma } from '@prisma/client'
import type { GetPrismaClientConfig } from '@prisma/client/runtime/library'
import { errorToString } from '~/utils/errorToString'

// Prisma caches its engine load per isolate and a request cancelled mid-load strands it for good (see
// docs/PRISMA-ENGINE-LOAD.md), so the Worker imports the engine statically and loads it at startup, outside any request.

type DriverAdapter = NonNullable<Prisma.PrismaClientOptions['adapter']>
type PrismaClientClass = new (options: Prisma.PrismaClientOptions) => { $connect(): Promise<void> }

export type EngineWarmup = { status: 'off' } | { status: 'loading' } | { status: 'ready' } | { status: 'failed'; error: unknown }

let engineModule: WebAssembly.Module | null = null
let warmup: EngineWarmup = { status: 'off' }
let warmupDone: Promise<EngineWarmup> = Promise.resolve(warmup)
let warmupReported = false

const WARMUP_SENTINEL = 'prisma-engine-warmup: no connection needed'

// Resolves at once with the statically imported module, so Prisma's cached load never spans an event-loop turn.
function loadStaticEngineModule(): Promise<unknown> {
	return Promise.resolve(engineModule)
}

export function withStaticEngine(config: GetPrismaClientConfig): GetPrismaClientConfig {
	const engineWasm = config.engineWasm
	if (!engineModule || !engineWasm || engineWasm.getQueryEngineWasmModule === loadStaticEngineModule) return config
	return { ...config, engineWasm: { ...engineWasm, getQueryEngineWasmModule: loadStaticEngineModule } }
}

// `__internal.configOverride` is typed and validated by Prisma's runtime but left out of the generated options type.
export function prismaClientOptions(adapter: DriverAdapter): Prisma.PrismaClientOptions {
	// Minimal, so an error in the logs never quotes what was asked for, such as an email
	const options = { adapter, errorFormat: 'minimal' as const, __internal: { configOverride: withStaticEngine } }
	return options
}

// The engine loads before the adapter connects, so this adapter's refusal means the load itself succeeded.
const warmupAdapter: DriverAdapter = {
	provider: 'sqlite',
	adapterName: '@prisma/adapter-d1',
	connect: () => Promise.reject(new Error(WARMUP_SENTINEL)),
}

const isWarmupSentinel = (error: unknown): boolean => error instanceof Error && error.message === WARMUP_SENTINEL

// Called once from the Worker's global scope, so the load belongs to no request. Never rejects.
export function startPrismaEngine(Client: PrismaClientClass, module: WebAssembly.Module): void {
	engineModule = module
	warmup = { status: 'loading' }
	warmupDone = Promise.resolve()
		.then(() => new Client(prismaClientOptions(warmupAdapter)).$connect())
		.then(
			(): EngineWarmup => ({ status: 'ready' }),
			(error: unknown): EngineWarmup => (isWarmupSentinel(error) ? { status: 'ready' } : { status: 'failed', error }),
		)
		.then(result => (warmup = result))
}

export function prismaEngineWarmup(): Promise<EngineWarmup> {
	return warmupDone
}

// Called on each request's first Prisma use. A failed startup load is not fatal (the first query loads the engine
// itself, still without a dynamic import), but it should reach Sentry once.
export function reportPrismaEngineWarmup(): void {
	if (warmupReported || (warmup.status !== 'failed' && warmup.status !== 'loading')) return
	warmupReported = true
	const detail = warmup.status === 'failed' ? errorToString(warmup.error) : 'still loading when the first request arrived'
	// A string, not the Error, so Sentry keeps this prefix and the per-request dedupe never hides the route's own report.
	console.error(`[prisma-engine] startup engine load did not finish, queries load it on demand (error=${detail})`)
}

export function resetPrismaEngineForTests(): void {
	engineModule = null
	warmup = { status: 'off' }
	warmupDone = Promise.resolve(warmup)
	warmupReported = false
}
