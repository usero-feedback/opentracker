# opentracker

Pivotal Tracker style story board with an MCP server for coding agents. React Router 7 (framework mode, file based routes in
`app/routes`) on Cloudflare Workers with D1 via Prisma. See README.md for setup, deploy and migrations.

# Commands

- `npm run dev`: local dev server at http://localhost:5173
- `npm run typecheck`: regenerates worker + route types, then `tsc -b`. Run after any large change.
- `npm test`: vitest over `app/`
- `npm run test:e2e`: Playwright, boots its own dev server on port 5188 (`E2E_PORT` to change), helpers in
  `e2e/utils/fixtures.ts`. Login and signup are rate limited per IP, so every auth attempt in a test goes through
  `useFreshClientIp()`.

# Dogfood

- Track opentracker work as stories in the public "opentracker" project on tracker.usero.io (not the Usero project; id from
  `list_projects`) through the `tracker` MCP: start a story when work begins, comment with the commits, finish it when shipped.
  How and when: `docs/DOGFOOD.md`.
- Operate the hosted tracker through its public MCP like a customer, never the REST API, UI scripts or D1. If the MCP can't do it,
  fix the MCP in `app/mcp/` with tests, then do it through the MCP.
- After any MCP or board-logic change, run `scripts/mcp-smoke.mjs` against a local dev server and extend it for new tools; steps
  in `docs/DOGFOOD.md`.
- Changing a shipped MCP tool or REST endpoint updates its description, `docs/mcp.md` (table, changelog, version), `API.md` and
  `README.md` in the same push.

# Performance

- Before adding a query to a page, board save or MCP tool, or when `page-trips.test.ts` fails, read `docs/PERFORMANCE.md`.

# Code style

- Strict typing. Never `any`; use `unknown` and narrow.
- Short comments only, and only where the code does not explain itself.

# Routes and data

- Prefer loaders and actions in page routes over separate API routes. `api.*` routes exist for the REST API only; the MCP server
  lives in `app/mcp` and is served from `app/routes/mcp.tsx`.
- Submit structured data with `jsonToFormData()` from `~/utils/deserialise` and parse it in the action with
  `deserialise(request, Schema)`. Use a discriminated union with a `type` field when one action handles several cases;
  `app/routes/_.profile.tsx` is the reference.
- Never manually build `FormData` unless uploading files.

# Database

- Before upgrading Prisma or touching how `workers/app.ts` loads it, read `docs/PRISMA-ENGINE-LOAD.md`.
- Schema is `prisma/schema.prisma`. Any change needs a migration; the steps are in README.md under Migrations. The generated SQL
  file is untracked until you `git add` it, so check `git status migrations/` before committing.
- No raw SQL; use the Prisma query builder.
