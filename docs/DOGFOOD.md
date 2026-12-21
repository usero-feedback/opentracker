# Dogfooding opentracker

We run our own work on the hosted tracker (tracker.usero.io) and we drive it the way a customer's agent would: through the public
MCP at `/mcp`. If the MCP makes something awkward, that is a bug in the product, and the fix ships here.

## Track the work as stories

Work on opentracker itself is tracked in its own public project, named "opentracker", on tracker.usero.io. Anyone can watch it;
only the maintainers' key can change it. Find its id with `list_projects` (by name, never hard-code it) and use the `tracker` MCP
server from any Claude Code session. It is not the Usero project any more; any `opentracker`-labelled story left there moves
over with `move_story`. Keep the `opentracker` label on stories anyway, so they stay easy to find.

- **Work begins:** find the story (`list_stories` with `search` or `label`), or file it with `create_story` and `state: "started"`.
  Otherwise `update_story` to `started`. One story per shippable change; split anything bigger than 8 points.
- **While working:** `add_comment` with the commit hashes and a line on what changed and why. One comment per push, not per commit.
- **Shipped:** `update_story` to `finished` once it is pushed and CI is green. Delivered, accepted and rejected are the human
  review steps; leave them to a human unless asked.
- **Changelog:** if people using the board will notice it, add a line to `app/changelog/changelog.md` in the same push.
- **Estimates:** our agents always give features points before starting them (`create_story` with `points`, or `update_story`
  first), so velocity means something. The product lets anyone start unestimated work; this is our rule, not the tool's.
- **Labels:** `list_labels` first; `create_label` for a missing one. Keep the set short and lowercase.

## Operate through the MCP, never around it

When an agent needs to do something on the hosted tracker (file stories, move them, label them), it uses the MCP tools, never the
REST API as a workaround, never the UI by script, and never the D1 database. If the MCP cannot do it, add or fix the tool in
`app/mcp/tools/` with tests, ship it, then do the thing through the MCP. Nobody should have to click through the board on an agent's behalf.

Log each friction you hit (missing tool, missing parameter, a confusing error or description) as a story with the `mcp` label, even
if you fix it in the same session; the changelog row in `docs/mcp.md` is the record of the fix.

## Test it end to end yourself

After any change to the MCP or the board logic it calls, run `scripts/mcp-smoke.mjs` against a local dev server before saying it
is done. It needs a local project and API key:

1. `npx wrangler d1 migrations apply leantracker --local`
2. Start a dev server on a free port: `npx react-router dev --port <port> --strictPort`.
3. Sign up locally, create a project and an API key on `/profile` (or seed a user, key hash and project into the local D1).
4. `node scripts/mcp-smoke.mjs http://localhost:<port>/mcp <key> <projectId>`. It must print `ALL PASSED`.

Extend the script when you add a tool. It writes test data, so never point it at a real board.

## Change a shipped tool or API: update every surface in the same push

A change to an MCP tool (name, arguments, behaviour, errors) or the REST API updates, in the same push:

- the tool's `description` and the server instructions in `app/mcp/registry.ts` (they route the model, so they must be current),
- the tool table and a changelog row in `docs/mcp.md`, plus `MCP_SERVER_VERSION` (`registry.test.ts` checks both),
- the tool list in `README.md` and any affected request or note in `API.md`.
