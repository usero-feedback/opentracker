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

## At scale

`STORIES=20000 npx vitest run app/test/scale.measure.test.ts --disable-console-intercept` measures every page on a board that size (about
a minute; any number works). On 24 December 2026, as trips / queries / size of the answer:

| Page | 125 stories | 1,000 | 20,000 |
| --- | --- | --- | --- |
| Board | 4 / 22 / 37 KB | 4 / 25 / 134 KB | 5 / 96 / 2.4 MB |
| Done view | 5 / 24 / 153 KB | 5 / 31 / 386 KB | 6 / 99 / 2.7 MB |
| Everything else, MCP included | same trips and queries at every size | | |

Every view sends every open story, and past six queries they also queue for a connection. D1 limits how many queries one request may make.

Done adds its newest whole iterations holding at least 200 accepted stories, and 200 more for each "Show more" (`?show=`, up to
10,000). `app/utils/done-window.ts` works out where to stop from the accept dates, which takes the extra trip. It cuts inside an iteration
too big to send whole, but never the current one: the board counts its points from its stories, so every view sends all of those. Before
this, Done sent every accepted story: 54 queries and 1.2 MB at 1,000 stories, 692 and 23 MB at 20,000.
