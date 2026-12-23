# Keeping opentracker fast

A page is slow when it asks the database one thing, waits, then asks the next. The queries themselves take under a millisecond.

- The Worker runs beside the database: `placement` in `wrangler.jsonc`. If the database moves, move this too. To see where a page
  ran: `curl -sI <page> | grep cf-placement`. Where the database is: `served_by_colo` in the `meta` of any D1 query.
- A Prisma `include` or nested `select` sends one more query per relation, one after another. For anything a page waits on, read the
  relations side by side with `Promise.all` and join them in code, as `withRelations` in `app/utils/tracker-db.server.ts` does.
- Board routes start with `openBoard` (`app/utils/open-board.server.ts`): person, role and project in one trip.
- A Worker has six connections, so past six queries at once the rest queue.
- Fewer trips never justify a table scan. `some` on a relation reads every row of the outer table unless something else narrows it.

## The check

`app/test/page-trips.test.ts` runs in CI with the unit tests. It counts the trips and queries of each page, board save and MCP tool, and fails over a limit,
listing what was sent. It counts instead of timing, so a busy machine can't fail it. The limits are what each took on 23 December 2026,
not a rule: if one more trip makes a page better, raise the number in the same commit. If a page got cheaper, lower it.

- `TRIPS=1 npx vitest run app/test/page-trips.test.ts --disable-console-intercept` prints every count.
- `TRIPS=board ...` also prints what the board sends.
- A new page or tool gets a line there.
