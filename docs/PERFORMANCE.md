# Keeping opentracker fast

A page is slow when it asks the database one thing, waits, then asks the next. The queries themselves take under a millisecond.

- The Worker runs beside the database: `placement` in `wrangler.jsonc`. If the database moves, move this too. To see where a page
  ran: `curl -sI <page> | grep cf-placement`. Where the database is: `served_by_colo` in the `meta` of any D1 query.
- A Prisma `include` or nested `select` sends one more query per relation, one after another. For anything a page waits on, read the
  relations side by side with `Promise.all` and join them in code, as `withRelations` in `app/utils/tracker-db.server.ts` does.
- Board routes start with `openBoard` (`app/utils/open-board.server.ts`): person, role and project in one trip.
- A Worker has six connections, so past six queries at once the rest queue.
- Fewer trips never justify a table scan. `some` on a relation reads every row of the outer table unless something else narrows it.

## Live updates

An open board hears of a change over its socket, then loads. With `PATCH_BOARDS` in `app/live/patching.ts` it loads only the stories that
changed. That constant is `'nobody'`, `'everyone'` or a list of project ids, and the page, `/changed` and the drift report all go by it.
**It is `'nobody'` now**, so a board loads everything again. On a public project it holds for visitors as well: their boards are patched too,
but never send drift reports, so a mistake that only visitors see goes unreported.

Setting it back turns off the patching and the drift reports: new pages stop asking, and tabs still open get a 404 from `/changed`, so each of
their updates costs that request and then a full load. It does not undo the numbers: they, the ids in the messages and the write behind them
stay, as all of that runs either way.

The rule: a board is never quietly wrong. Any doubt means a full load.

- **Every write names its stories.** Call `projectChanged(prisma, projectId, stories)` before the write: the ids of the stories whose own
  cards change, `'everything'` for more than that (settings, members, epics, velocity, a story leaving accepted), or `[]` when only a
  label was added. A story waiting for the one that changed is found by `/changed`; name it yourself only when the write ends the
  waiting, as a delete does.
- **Every change has a number.** After the response `flushProjectChanges` raises the project's `BoardChange.last`, then sends the
  number and the ids. A board loads with `lastChange`, read before its stories, so it has every change up to that one. A gap means it
  missed something. No number, or no ids, means load everything, which is also what tabs from before the numbers do. If raising the number
  takes over 2 seconds the boards are told without it. It may still land later: nobody was told that number, so the next change shows a gap.
- **`/tracker/:id/changed?id=…&id=…&story=…`** answers with those stories, and the ones waiting for them, made by the same code as the
  board (`app/utils/board-data.server.ts`). Anything a visitor must not see is left out there, once for both.
- `mergeBoard` (`app/live/merge-board.ts`) puts the answer into the board, or returns null when only a full load will do. `HeardChanges`
  (`app/live/heard-changes.ts`) works out what a board still has to ask for.
- **The board's `clientLoader` decides** (`app/live/load-board.ts`): `/changed` when the board on screen owes named stories, else everything.
  The descriptions that come along go into the board's store before the cards draw.

A full load comes instead when:

- a number is missing, a change is to everything or to more than 50 stories, or the socket was away;
- a number comes that is below the board's own, comes again for another change, or is the board's own long after it loaded: it was late, or
  the database was restored;
- `/changed` fails, takes over 10 seconds, has the wrong shape, or leaves out a story it was asked about (`app/live/fetch-changes.ts`);
- the answer is for someone else (signed out in another tab, or a new role) or for the next iteration;
- the page shows Done, Epics or an open epic, or `?story=` names a story the board doesn't have;
- an accepted story stops being one, or the open story is gone;
- Back or Forward opened the page, as the browser can rebuild it from HTML it stored long ago;
- this tab saved something. Opening Epics on a patched board loads it too, as a patch leaves their progress as it was;
- 15 minutes have passed since the last full load, by the date or by a clock nobody can set back, or the iteration has ended by the date.

**Drift.** When the 15-minute load comes and nothing was heard around it, the page compares it with the patched board
(`app/live/board-drift.ts`). If they differ it posts field names and counts, never what a story says, to `/tracker/:id/drift`, which logs
`A patched board was wrong` as an error, always in those words so Sentry keeps one issue, with the project, fields and counts as its cause.
It takes reports from the project's team alone: two a minute from a person, two for a project and ten in all. Those limits are for each
Worker isolate; a cap across all of them would need storage. What nothing announces shows up there as well: a person's new name or
address, a renamed or deleted API key, and old Pivotal ids. Boards have those up to 15 minutes late.

The story open by its link is compared as well, at the address the page has by then, in the views that are patched: which one it is and
where it shows, its card, its description, and whether it exists at all. A patched board without the description is not wrong, as the card
asks for it. Nor is one that never had the story now open, as only the server can tell of that. Text the card asked for itself is not
compared, so a description changed without moving `updatedAt` could stay old for up to 15 minutes and go unreported. No write does that.

**Trying it.** In a browser test, `patchBoards(context)` (`e2e/utils/fixtures.ts`) turns it on; `VITE_PATCH_BOARDS=1 npm run test:e2e` runs
every test that way. Both work on a dev server only: a production build leaves out all but the constant. `live-board.spec.ts` and
`realtime-stress.spec.ts` run their tests both ways.

`app/test/board-changes.test.ts` makes 300 random changes through the board, MCP, REST, GitHub, imports, members and settings, and holds
each merged board to a fresh load, for an owner, a viewer and a visitor. A write that names too little fails there, with the change and the
card that is wrong. It prints its seed: `SEED=123 npx vitest run app/test/board-changes.test.ts` repeats a run, `CHANGES=2000` makes a
longer one. A new board action or MCP tool that writes needs an entry in `app/test/board-world.ts`. Its other tests lose and swap messages,
mix in a tab's own saves, make changes at the same time, fail writes halfway, end iterations, restore the database and turn patching off.

Half of those 300 changes go, where they can, to a story someone has open, and closed and accepted stories are often opened: a deleted
closed story once stayed on screen, and changes to just any story seldom found it. `open-story.test.ts` has those cases one by one. Each
comparison also checks that the drift report has nothing to say of a board that is right.

Some stories tie on purpose, and one run has the clock stopped: whatever a board lists needs a last sort key, the same on the server and in
`mergeBoard`. Accepted stories lacked one until 26 December 2026. That day the test of an iteration's end failed once, while the check for a
restored database was switched off on purpose, and never again as it was. The missing key is the likely cause: with that check off and more ties
in the test, it fails on 5 of 40 seeds without the key and on none with it. The first failure's output was not kept, so this was not proven.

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
| Board | 4 / 22 / 24 KB | 4 / 25 / 86 KB | 5 / 96 / 1.5 MB |
| Done view | 5 / 24 / 95 KB | 5 / 31 / 239 KB | 6 / 99 / 1.6 MB |
| Everything else, MCP included | same trips and queries at every size | | |

Every view sends every open story, and past six queries they also queue for a connection. D1 limits how many queries one request may make.

Done adds its newest whole iterations holding at least 200 accepted stories, and 200 more for each "Show more" (`?show=`, up to
10,000). `app/utils/done-window.ts` works out where to stop from the accept dates, which takes the extra trip. It cuts inside an iteration
too big to send whole, but never the current one: the board counts its points from its stories, so every view sends all of those. Before
this, Done sent every accepted story: 54 queries and 1.2 MB at 1,000 stories, 692 and 23 MB at 20,000.

## Only Done reads every accepted story

Every board load used to read them all, for velocity, the count beside Done, the velocity report's bars and Done's window. Now:

- Velocity comes from `recentAccepts` (`app/utils/velocity.server.ts`), which the board, the projects page, REST and MCP share. It reads
  the iterations being averaged, and when those start quietly asks whether anything was accepted before them. Accepts with no date are
  all read, as they count from their last change.
- The count is `countAccepted`, a `groupBy` answered from the index. Prisma's `count()` goes through each story's row as well.
- The bars come from `/burnup` with the burnup, when the report opens. The board still sends an empty `velocityData`: a tab from before
  this crashes without it. With it, that tab's report has no bars until it is reloaded.
- `?view=done` still reads them all, to know where to stop, and works out the rest from the same rows.

A board with 1,800 of its 2,000 stories accepted gets 323 rows back instead of 2,015. D1 bills rows gone through, and there it saves
nothing (2,970 against 2,862), because the count still walks the index. It costs the board two more queries and no trip (so three more than
the table above, with the number of its last change), and `get_plan` and `list_epics` one trip, as they have to know the project's calendar first.
`app/test/velocity-reads.test.ts` compares every number with one worked out from all the stories, over some 150 kinds of project.

## Descriptions come after the board

They were more than half of what a board sent, on every load and every live update. In the table above each is 465 characters; with them
the board was 37 KB, 134 KB and 2.4 MB, and Done 153 KB, 386 KB and 2.7 MB. Now:

- The board sends each story's task count in place of its description (`app/utils/board-story.ts`). The server still reads the text to
  count from it; a stored count would need a column that every write and import keeps right.
- `?story=` in the address adds that one story's description. A link shows it in the page itself, and as an open story is always in the
  address, each live reload brings its text and its other fields from the same moment.
- `/tracker/:projectId/descriptions?story=` answers for up to 50 stories (`app/live/descriptions.ts` asks). Cards on screen are gathered
  into one or two requests, then those scrolled to, pointed at or focused. An opened story asks for itself at once. With Save-Data on,
  only opened stories ask.
- They are read by id alone, and other projects' stories dropped in code. Filtered by project too, from about ten ids SQLite picks the
  project's index and reads all its stories: 1,001 rows for ten ids in a project of 1,000, against 20.
- What is kept goes by story id and version, the story's `updatedAt`. Every write of a description has to move it, or boards go on
  showing the old text; `app/test/descriptions.test.ts` checks the ones there are.
- The editor, ticks and drafts are drawn only once the text is there (`StoryDescription.tsx`), and `useAutosaveField` takes a description
  only from a story that has one. Never fill a missing description with `''` to please a type: it could be saved.
- A tab left open over the deploy that brought this in is told to reload in place of each description, and can't save over one.
