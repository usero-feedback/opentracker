// Prisma's query engine, imported by the Worker entry as a compiled module (wrangler's CompiledWasm rule).
declare module '.prisma/client/query_engine_bg.wasm' {
	/** null on the dev server and in tests (vite.config.ts) */
	const wasmModule: WebAssembly.Module | null
	export default wasmModule
}
