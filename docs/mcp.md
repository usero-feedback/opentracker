# Tracker MCP server

Tracker runs a remote [Model Context Protocol](https://modelcontextprotocol.io) server at `https://tracker.usero.io/mcp`. Point
Claude Code (or any MCP client that speaks streamable HTTP) at it and the agent can read the board, file stories, mark them
started and finished, and leave comments, without leaving the editor.

## Setup

1. Sign in to [tracker.usero.io/profile](https://tracker.usero.io/profile) and click "Create a key and copy the command". The key
   (`lt_...`) is shown once. You can hold several keys and revoke one without touching the others.
2. Run the command in your project. It looks like this:

```bash
claude mcp add --transport http tracker https://tracker.usero.io/mcp --header "Authorization: Bearer <key>"
```

For a user-level entry that keeps the key out of the config file, put the key in an env var and reference it:

```json
{
	"mcpServers": {
		"tracker": {
			"type": "http",
			"url": "https://tracker.usero.io/mcp",
			"headers": { "Authorization": "Bearer ${TRACKER_API_KEY}" }
		}
	}
}
```

Auth is bearer API key only. There is no OAuth flow and no signup tool; a missing or wrong key gets a JSON-RPC 401 pointing at the
profile page. The key acts as you: the agent sees every project you are a member of, with your role on each. Owners and members
can change a project; a viewer's key can read it, and every write tool answers with an error saying so. Only owners can rename a
project or change its sharing. People are invited on the board's Members page, not through the MCP.

## Transport

Stateless streamable HTTP with JSON responses. `POST /mcp` with JSON-RPC 2.0. `GET /mcp` returns a short JSON description, or 405
when the client asks for `text/event-stream` (there is no server push). No sessions, no resumption.

## Tools

| Tool            | Read-only | What it does                                                                                                                                     |
| --------------- | --------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| `list_projects` | yes       | Projects the key's user is a member of, with `role` (owner, member or viewer), story counts per state, `isPublic`, the point scale (`pointScale`, `pointValues`), `estimateBugsAndChores`, `velocity` (what the board plans with now, as in `get_plan`), `initialVelocity` (what it started with, used until accepted stories give an average) and the board URL. Call first for a projectId. |
| `list_stories`  | yes       | Stories in board order: current iteration and backlog top to bottom (work in progress first, then unstarted), then the icebox. Filters: `query` (a whole search in Pivotal Tracker's syntax, the same as the board's search box, comments and GitHub's commit lines included: [search.md](search.md)), state, type, label name, text `search` in titles and descriptions (an id such as `187000109`, `#12` or `TR-12` puts the story with that number first, then any with that `pivotalId`, accepted, closed or neither), `owner` ("me" or a member's email), limit/offset; they all combine. `blocked` is true while a story has a `blockedReason` or waits for a story in `blockedBy` (`id`, `number`, `title`, `state`) that isn't accepted or closed yet. Accepted and closed excluded by default. A `query` with words in it puts the best match first: every word in the title, then label names, the description and comments, with ties in board order. With `query`, accepted stories come after every open one when it asks for them (`includedone:true`, `state:accepted` or an id), best match first and then newest, and `acceptedNotShown` counts those that match but were left out. Closed ones need `state:closed` or an id, not `includedone:true`, come after those and are counted in `closedNotShown`. With the state filter, or `state:` in the `query`, both counts can be 0 even though such stories match. `stories` only holds exact matches: when nothing matches the `query` and filters, and a word of it is in no story of the project, whatever its state, `near` may have what a close word finds (`query` that was searched, `replaced` with each word `typed` and `searched`, the first 10 `stories` or `limit` if that is lower, `totalCount`, `acceptedNotShown`, `closedNotShown`; for more, pass its `query` with the same filters from offset 0, as the order differs). It is null otherwise, and when nothing is close, the `query` has more than four plain words, or more than two of them are in no story ([search.md](search.md)). A release in Current or Backlog has `projectedDate`, the last day of the iteration it lands in at the current velocity (null on everything else). |
| `get_story`     | yes       | One story with labels, every comment and `history`: its newest 20 changes plus its newest 5 moves up or down the list, together newest first (`at`, `actor`, `actorType` (`apiKey`, `person`, `github` or `import`), `person` (below), `field`, `oldValue`, `newValue`; long values cut at 500 characters). A move within the backlog or icebox is there as `position`, from `below #12 Fix login` to `up, above #5 Add tax`. `blocked`, `blockedReason` and `blockedBy` as in `list_stories`; a blocker added or removed is in `history` as `blocker`, by number (`TR-12`). A rejected story carries `rejectionReason`, the newest "Rejected: " comment without the prefix. A release has `projectedDate`, as in `list_stories`. |
| `get_plan` | yes | The plan the board shows: `velocity` (the one the board plans with), `iterationLengthDays`, `currentIteration` and `futureIterations` (4 unless you pass `futureIterations`, up to 26), each with `startDate`, `endDate`, `capacity`, `points`, `acceptedPoints`, `storyCount` and its stories in board order, each with `blockedReason` and `blockedBy` (`id` and `number` of the stories it waits for that aren't accepted or closed yet). `releases` has every open release with `deadline`, `projectedDate`, `late` and `daysLate`; `unestimated` has the count and the first few planned stories that still need points. Lists at most 40 stories (100 when you pass `futureIterations`), 25 releases and 10 unestimated stories; `notShown` says what was left out and how to read it. A title or blocked reason over 120 characters is cut and ends in "…". |
| `my_work` | yes | The key's user's unfinished stories across every project they are an owner or member of: grouped by project (newest first) and, in each, rejected first, then started, finished, delivered and unstarted, in board order. Each story carries `project` (`id` and `name`). limit/offset as for `list_stories`. |
| `next_story` | no | Pick up the next story for an agent working the board in a loop (`next_story`, do it, `update_story` finished). Rejected stories first, then the top unstarted story in board order (current iteration, then backlog); never in-flight work, blocked stories, the icebox, releases or a story owned by someone other than the key's user (unowned and your own are fine; an owner who has left the project or is now a viewer counts as none, here and in the counts). Optional `type` (feature, bug, chore) and `start` (default true: moves it to started, and parallel callers never get the same story). Returns the story with labels and comments newest first (a reworked rejected story keeps its `rejectionReason`), or `story: null` with a message and counts (`blocked` and `ownedByOthers` included) when nothing is left. Either way `skipped` names up to 5 stories it passed over because each waits for another, with what they wait for (`waitsFor`: `id`, `number`, `title`, `state`). |
| `create_story` | no | New story. Title, description, type, points (one of the project's `pointValues`; bugs and chores only when the project estimates them), labels, deadline, `owners` and `requester` (emails or "me"; the requester defaults to the key's user), and an optional state: unscheduled (default, icebox) or any other state but closed straight into the current iteration. Safe to call in parallel. |
| `update_story` | no | Patch title, description, type, points (on the project's scale, as for `create_story`), labels (full set), blockedReason (a typed note; null clears it), `blockedBy` (full set of up to 20 ids of stories in this project it waits for; [] clears; each blocks until it is accepted or closed; the story itself, or one that already waits for it, is refused), `deadline` (YYYY-MM-DD, releases only, null clears), `proofUrl` (the PR or preview link, http or https, null clears), `owners` (full set of up to 5 owner or member emails, or "me"; [] clears), `requester` (anyone on the project, by email or "me") and state. State changes use the board's transition logic, so column and position match the UI (out of the icebox into the current iteration, unscheduled back to the icebox). With state `rejected`, an optional `reason` is saved as a "Rejected: " comment. State `closed` means it won't be done: any story but an accepted one leaves the board with its history and comments, and an optional `comment` is saved with it or not at all. A closed story only takes `unscheduled`, which reopens it into the icebox. |
| `reorder_story` | no | Change a story's place on its board, as dragging does. Exactly one of `beforeStoryId`, `afterStoryId` or `to` (`backlog_top`, `backlog_bottom`, `icebox_top`, `icebox_bottom`). Out of the icebox a story becomes unstarted, into it unscheduled; accepted and closed stories cannot be moved. Work in progress stays above unstarted stories. Returns `story`, its neighbours `above` and `below`, and a `note` when it could not go exactly where asked. The story's `history` keeps who moved it. Safe to call in parallel. |
| `add_comment`   | no        | Add a markdown comment to a story. The board shows it as the key's user, then the key's name.                                                     |
| `list_labels`   | yes       | The project's labels; label arguments elsewhere take these names exactly.                                                                        |
| `create_label` | no | Add a label (name without commas, optional hex colour). Returns the existing one with `created: false` if the name is taken. |
| `list_epics` | yes | The project's epics, highest priority first (`position` 1 is the top). Each has `stories` and `points` split into `accepted`, `inProgress` and `unstarted` with a `total`, plus `unestimated`, `projectedDate` (when its last planned story should be done, null with none planned) and `icebox` (stories that date leaves out). Closed stories count in none of it. An epic is a label: `list_stories` with `label` set to its name lists its open stories. |
| `create_epic` | no | New epic: name (no commas), optional `description` and `position`. Uses the label with that name or creates it. |
| `update_epic` | no | Change an epic's name (renames its label on every story), `description` or `position`. |
| `move_story` | no | Move a story with its comments and labels to another project; the key's user must be an owner or member of both (`projectId`, `storyId`, `toProjectId`). It takes the target's next story number; labels are matched by name or created. Unscheduled and unstarted land in the icebox, started to rejected keep their state in the current iteration, accepted stays in Done with its `acceptedAt`, closed stays closed. Points move as they are, even onto another point scale; owners who can't own stories in the target are dropped. |
| `create_project` | no | New project: name, optional `iterationLengthDays` (1 to 30, default 7), `velocity` (default 10) and `isPublic` (default false). |
| `update_project` | no | Owners only: rename a project or set `isPublic`. A public board is viewable read-only by anyone with its URL; only its owners and members can change it. |

Every story returns `pivotalId` (except in the short lists of `get_plan`), its id in Pivotal Tracker or null, so an id cited in an old commit
finds it through `list_stories` with `search`. Every story returns `startedAt` and `startedBy` (the name of the API key that started it, or null when a person did; a key named
like an email shows only the part before the @), `proofUrl` and `rejectionReason` (on a rejected story, the newest "Rejected: " comment
without the prefix, from every tool including `list_stories`; null when the reviewer gave none). Starting a story through `update_story`, `create_story` or `next_story` puts the
key's name on its card; going back to unstarted or the icebox clears it. Every story also returns `requestedBy` and every comment
`author`: the part of the email before the @ of the person who wrote it, or whose key did. Every story
returns `owners`, the emails of the people doing it.

People can choose a name on their profile page. `requestedByName`, `ownerNames` (in the order of `owners`), a comment's `authorName`
and `person` in `history` have it, or the part of the email before the @ for someone without one and for anyone who isn't on the project now. Two people can have the same name,
so use emails to say who you mean. A comment's `agent` is the name of the API key that wrote it, null when a person did, when the key
was revoked and on comments from before v1.20.0. `person` is whoever made the change or, when `actorType` is `apiKey`, whose key did;
it is null for GitHub, an import, a revoked key, and an agent's changes from before a JSON import, which matches keys by name only.

Starting a story that has no owners (board, `update_story`, `create_story` or
`next_story`) makes the person, or the key's user, its owner; pass `owners` in the same call to start it for someone else.
Someone who leaves the project, is removed or becomes a viewer comes off its unaccepted stories, as an `owner` change in each
one's `history`; accepted stories keep their owners.

Rate limit: 120 tool calls per minute per person, whichever of their keys they use, per Worker isolate.

## Local smoke test

```bash
curl -s http://localhost:5173/mcp -H "Authorization: Bearer lt_..." -H "Content-Type: application/json" -H "Accept: application/json" \
  -d '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"curl","version":"0"}}}'
```

`node scripts/mcp-smoke.mjs http://localhost:5173/mcp <key> <projectId>` runs every write tool end to end against a local project
(it writes test data, so never a real board); setup in [DOGFOOD.md](DOGFOOD.md).

Code lives in `app/mcp/` (registry, types, one file per tool under `tools/`) and `app/routes/mcp.tsx`. `app/mcp/registry.test.ts`
fails if a tool is registered without a row in the table above, or documented without being registered.

## Changelog

| Version | Change                                                                                                       |
| ------- | ------------------------------------------------------------------------------------------------------------ |
| v1.22.0 | `query` in `list_stories` puts the best match first (title, label, description, comments) where it was board order; queries of keywords only keep board order, and accepted and closed stories still come after every open one. New `near` field with `query`: when nothing matches and no story in the project has a word, what another form or a near spelling of it finds, kept apart from `stories` so an exact answer is never mixed with a guess. `TR-12` works wherever `12` and `#12` do in `query` and `search`. |
| v1.21.0 | A story can be closed, for "we're not doing this": `update_story` with state `closed`, and `comment` to say why in the same save (both or neither). It leaves the board, counts toward nothing and stops blocking others. State `unscheduled` reopens it into the icebox; every other state is refused until then, so nobody restarts one unaware. `list_stories` leaves closed stories out unless asked (`state` `closed`, `state:closed` or an id) and returns `closedNotShown` with `query`. |
| v1.20.0 | People can choose a name on the profile page. Every story returns it as `requestedByName` and `ownerNames`, every comment as `authorName`, and every change in `history` as `person`, which for an agent's change is whose key it was. Comments also return `agent`, the API key that wrote them. `requestedBy`, `author`, `actor` and `owners` are as before. `owner:` and `requester:` in `query` find people by the name too. |
| v1.19.0 | A story can wait for other stories: `update_story` takes `blockedBy`, their ids, and each blocks until it is accepted, then unblocks by itself (and blocks again if it leaves accepted). Every story returns `blockedBy` and `blocked`, which also covers the `blockedReason` note; `get_plan` lists the open ones, `is:blocked` finds them, and `history` has `blocker` changes. `next_story` passes over a waiting story and says in `skipped` what it waits for. `blockedReason` works as before. |
| v1.18.0 | `history` in `get_story` says who moved a story up or down its list, on the board or with `reorder_story`: `field` is `position`, `oldValue` where it stood (`below #12 Fix login`) and `newValue` where it went (`up, above #5 Add tax`), with the titles of that moment. Moves of one story by the same person or key within 10 minutes, with no other change between them, are one entry from start to end, and none when it ends where it began. The newest 5 moves come on top of the newest 20 other changes, so reordering never hides those. After a move to another project only `up` or `down` is left. |
| v1.17.1 | `query` in `list_stories` finds code names in what GitHub commits and pull requests said, as typed: `round_tax`, `@types/node`, `[WIP]`. They were stored with markdown escapes, so names with `_`, `*`, `` ` ``, `~`, `[`, `]`, `\`, `@`, `&` or `<` were missed. In `search`, `%` and `_` are now themselves, as in `query`; they matched any character. |
| v1.17.0 | `list_stories` takes `query`, a search in Pivotal Tracker's syntax (`label:billing state:started -type:chore "exact phrase"`), the same one the board's search box takes, and returns `acceptedNotShown` with it. `search` no longer fails on text over 48 characters, and ignores case in every script. |
| v1.16.0 | Commits and pull requests on GitHub can move stories ([github.md](github.md)). In `history`, `actorType` is `github` for a change they made and `actor` is the GitHub login; their comments have an `author` like "octocat (GitHub)". |
| v1.15.0 | Old Pivotal Tracker ids: every story returns `pivotalId`, and `list_stories` with `search` set to an id (`187000109` or `#187000109`) finds that story, accepted or not. A story's own number comes first when both match. |
| v1.14.0 | New `get_plan`: the current and coming iterations as the board shows them (dates, points against capacity, stories), every open release against its deadline with how many days late it is, and the unestimated stories in the plan. New `reorder_story`: put a story before or after another, or at the top or bottom of the backlog or icebox. `update_story` sets, changes and clears a release's `deadline`; a date that does not exist, such as 2026-02-31, is now refused wherever a deadline is set. `velocity` on a project is now the one its board plans with; it was the starting velocity, which is now `initialVelocity`. |
| v1.13.1 | `next_story` hands out stories whose only owners have left the project or become viewers, and stops counting them in `ownedByOthers`; starting one makes the key's user its owner in their place. Leaving, being removed or becoming a viewer now takes someone off the project's unaccepted stories, recorded in `history`. |
| v1.13.0 | New `my_work`: your unfinished stories across every project in one call, each with its project's id and name. |
| v1.12.0 | Projected dates: `list_stories` and `get_story` return `projectedDate` on releases, and `list_epics`, `create_epic` and `update_epic` return it on epics with `icebox`, the stories it leaves out. Same dates as the board, at the current velocity. |
| v1.11.1 | An API key can be renamed on the profile page; `startedBy` and the `actor` of every change it made in `history` follow the new name. |
| v1.11.0 | Epics: new `list_epics` (priority order, with accepted, in progress and unstarted stories and points), `create_epic` and `update_epic` (name, description, position). An epic is a label, so stories join one through `labels` and `list_stories` filters by its name. |
| v1.10.0 | Project point scales: `points` takes the project's own scale (linear 0,1,2,3, powers of 2 0,1,2,4,8 or Fibonacci 0,1,2,3,5,8, set on its Settings page) and any other value is refused with the allowed ones; 0 is now a real estimate. `list_projects`, `create_project` and `update_project` return `pointScale`, `pointValues` and `estimateBugsAndChores`; points on a bug or chore are refused unless the project estimates them, changing a story to a type that takes none clears its points, and stories return `points: null` on one, as the board shows it. |
| v1.9.0 | Story owners: `create_story` and `update_story` take `owners` (emails of owners or members, or "me", up to 5) and `requester` (anyone on the project); every story returns `owners` as emails. Starting a story with no owners makes the key's user its owner, `next_story` included, and `next_story` skips stories owned by someone else. `list_stories` filters by `owner` ("me" lists your own work). Owner and requester changes show in `history`. |
| v1.8.0 | Team projects: a key reaches every project its user is a member of. `list_projects` returns `role` (owner, member or viewer); every write tool refuses a viewer with an error that says so; `update_project` is owners only; `move_story` needs owner or member on both projects. Stories return `requestedBy` and comments `author`; what a key writes, history included, records its user. Owners and members can revert a change on the board. |
| v1.7.0 | Story history: every change to a story is recorded with who made it (API key name, person or the Pivotal import), the field and the old and new value. `get_story` returns the newest 20 as `history`. The board shows it on the open story, where the owner can revert a change. |
| v1.6.1 | `list_stories` lists work in progress above unstarted stories, as the board shows them, even where older positions put an unstarted story higher. `create_story` with an in-progress state places the story at the top of its group, as `update_story` would, instead of at the bottom of Current. |
| v1.6.0 | Agents on the board: a story started through the MCP records the key (`startedBy`, `startedAt`) and its card shows the name. `update_story` takes `proofUrl` (the PR or preview link shown beside Accept and Reject) and, with state `rejected`, a `reason` saved as a "Rejected: " comment; stories return `rejectionReason`. |
| v1.5.0 | Blocked stories: `update_story` takes `blockedReason` (a short reason, or null to unblock), every story returns it, and `next_story` skips blocked stories; when that leaves nothing, its counts and message say how many are blocked. `create_label` refuses names with commas, which the CSV export would split. |
| v1.4.1 | `update_story` says tasks are markdown checkbox lines (`- [ ]`, `- [x]`) in the description, which the board shows as a checklist. |
| v1.4.0 | New `next_story`: picks rejected work first, then the top of the queue, and claims it as started so parallel agents never share a story. The server instructions describe the loop. |
| v1.3.0 | New `create_project`, `update_project` (rename, public or private) and `move_story` (to another project you own, with comments and labels). `list_projects` returns `isPublic`. |
| v1.2.0 | `list_stories` returns board order (current iteration and backlog, then icebox); it returned the icebox first. Stories carry `acceptedAt`, which drives velocity. Every iteration a story gets is the real current iteration, not 1. |
| v1.1.0 | New `create_label`. `create_story` takes `state` and no longer fails on parallel calls. State changes out of the icebox now set the current iteration (they left it empty, so accepted stories skipped velocity), and passing a story's current state repairs it. |
| v1.0.0  | First release: list_projects, list_stories, get_story, create_story, update_story, add_comment, list_labels. |
