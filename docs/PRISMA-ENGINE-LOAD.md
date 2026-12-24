# Prisma's engine loads at startup

Read this before changing `app/utils/prismaEngine.server.ts`, the Prisma imports in `workers/app.ts` or the `.wasm` external in
`vite.config.ts`, before upgrading Prisma, or when errors say "This promise was created by a request that has since ended".

**What went wrong (24 December 2026).** 9 of 126 requests failed with a 500 within minutes of a deploy. Prisma loads its WASM engine once
per isolate and keeps the promise, even one that never finishes. On Workers a promise can only settle in the request that made it. When an
isolate's first query came from a request that was cancelled while the engine loaded (typing on in a search does that), every later query
on that isolate failed until it was replaced. Usero had the same bug in November.

**The fix.**
- `workers/app.ts` imports the engine statically and loads it from the global scope, with a throwaway client whose adapter refuses to
  connect. No request owns the load. Prisma loads the engine before it connects, so the refusal means the load worked.
- Every client gets `__internal.configOverride`, which gives Prisma that module in place of its own dynamic import.
- Only compiled code is shared; each request still has its own client and database binding.
- The dev server and tests get no static engine (`vite.config.ts`) and load it the ordinary way.
- If the startup load fails, `[prisma-engine]` is logged once and queries load the engine themselves.

**Upgrading Prisma.** `prismaEngine.server.test.ts` loads the real engine this way and fails if Prisma changes the option. Prisma 7 has the
same shared load under other names (`getQueryCompilerWasmModule`). To reproduce the failure, see the Usero repo's
`docs/pm/tasks/prisma-engine-poison/`: production's window doesn't exist locally, so it slows the import down.
