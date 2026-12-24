# Full project export (JSON)

Export everything (JSON) in the board sidebar downloads one file, `<Project_name>_<yyyymmdd>_<hhmm>.json`. Only the project's
owners and members can download it (`GET /tracker/<projectId>/export.json`); viewers and the public get a 404, because the file
holds people's emails. Importing it on the new project page gives an identical project: same settings, story numbers, order,
states, iterations, labels, epics, comments and history.

The other export, CSV, has Pivotal's columns. Pivotal had no closed state, so a closed story has `closed` under Current State, at the
end of the file. Importing that CSV here keeps it closed; another tool may not know the word.

Validation lives in `app/utils/project-export/format.ts` (zod); this page and that file must agree.

## Shape

```json
{
  "format": "opentracker-export",
  "version": 1,
  "exportedAt": "2026-12-18T09:00:00.000Z",
  "project": {
    "id", "name", "velocity", "velocityOverride", "velocityWindow",
    "iterationLength", "iterationSchedule": [{ "from", "start", "length" }], "startWeekday",
    "pointScale", "estimateBugsAndChores",
    "nextStoryNumber", "isPublic", "privateRepos": ["repository URL"], "createdAt"
  },
  "labels": [{ "id", "name", "color" }],
  "epics": [{ "id", "label", "description", "createdAt" }],
  "stories": [
    {
      "id", "number", "pivotalId", "type", "title", "description", "state", "points", "priority", "iteration", "position",
      "labels": ["label name"],
      "deadline", "blockedReason", "blockedBy": [number], "proofUrl", "requester", "owners": ["email"], "startedBy",
      "createdAt", "updatedAt", "acceptedAt", "finishedAt", "startedAt",
      "comments": [{ "id", "author", "githubLogin", "body", "createdAt" }],
      "history": [{ "at", "actor", "actorType", "field", "from", "to" }]
    }
  ]
}
```

- Times are ISO 8601 in UTC. `null` means none.
- `type`: feature, bug, chore, release. `state`: unscheduled (icebox), unstarted, started, finished, delivered, accepted,
  rejected, closed (it won't be done). A server from before `closed` existed refuses a file with one. `deadline` (YYYY-MM-DD) is for releases only.
- `pivotalId` is the story's id in Pivotal Tracker, as text, or null when it didn't come from there. A file made before this
  field has none; the import then takes it from the "Pivotal #187000109" note a Pivotal import leaves under the description.
- `points`: usually a value on the project's `pointScale`, or null. An estimate made before the scale changed keeps its value.
- `labels` on a story are names from the top-level `labels` list, sorted.
- `epics` are in priority order. `label` names the epic and is one of `labels`; every story with that label is in the epic.
- `blockedReason` is a typed note. `blockedBy` are the numbers of the stories it waits for, accepted and closed ones included; each blocks until
  its `state` is accepted or closed. A file made before this field has none.
- `startedBy` is the API key name of the agent that started the story.
- `finishedAt` is since when a finished or delivered story has waited for review, null in every other state and when nobody knows. A
  file made before this field has none, and its stories then come in without one.
- Stories are in number order, one per line. Comments and history are oldest first.

## Project settings

- `project.createdAt` is the start of iteration 1, so `iteration` numbers line up after an import.
- `iterationLength` is the length in days of future iterations.
- `iterationSchedule` is null until the length or start day changes. After that it lists each stretch of the calendar: from
  iteration `from`, which starts on `start`, iterations run `length` days. The first is from iteration 1, or from 0 when the
  plan changed during iteration 1, so work accepted before the project keeps its weeks. Each stretch must start exactly where
  the one before leads, and no date here may be before 2000, or the import is refused.
- `startWeekday` (0 Sunday to 6 Saturday, UTC) is the day future iterations start on. It is there to read; an import takes the
  calendar from `createdAt`, `iterationLength` and `iterationSchedule`.
- `pointScale`: linear (0, 1, 2, 3), powers (0, 1, 2, 4, 8) or fibonacci (0, 1, 2, 3, 5, 8).
- `estimateBugsAndChores`: whether bugs and chores take points and count toward velocity.
- `privateRepos`: the GitHub repositories that were private when they last sent a delivery, sorted. A public board hides proof links
  into them from visitors, and so does a copy made from this file.
- `velocity` is the initial velocity, `velocityOverride` the one set by hand on the board, and `velocityWindow` how many
  finished iterations the average covers (1 to 4).

## People

`requester`, `owners` and comment `author` are the emails of people on the project when it was exported. Someone who has left
is null, or missing from `owners`. `owners` is in the order they were added. The names people choose on their profile are not in the
file, and neither is which agent wrote a comment: after an import it shows its author alone.

A comment a commit or pull request left has no `author`; `githubLogin` is who pushed or merged it, and null on every other comment.

## History

One row per change to one field. `from` and `to` are text, `null` meaning none.

- `actorType`: `person` (`actor` is their email), `agent` (`actor` is the API key name), `import` (a Pivotal CSV import) or
  `github` (`actor` is the GitHub login that pushed or merged). A server from before `github` existed refuses a file with one.
- `field`: created, title, description, type, points, priority, deadline, blockedReason, proofUrl, state, label (added is
  null → name, removed is name → null), owner (the same, with emails), requester (emails), project (moved between projects),
  imported, position, blocker.
- `blocker`: a story it waits for, by number: added is null → `TR-12`, removed is `TR-12` → null. A server from before `blocker`
  existed refuses a file with one.
- `position`: a move up or down its list. `from` and `to` are JSON: `{"above", "below", "at"}` for where it stood and
  `{"move", "above", "below"}` for where it went. `above` and `below` are the stories next to it then (`{"number", "title"}` or null),
  `move` is `up` or `down`, `at` its old `position`. After a move between projects only `move` is left. A server from before
  `position` existed refuses a file with one.
- `imported`: the story came from a JSON import. `from` is its id in the exported project. `to` names the people the import
  couldn't match, such as `Not on this project: requester sam@example.com; comments 4, 6 by sam@example.com`, and a
  deadline it left out, such as `Deadline left out, not a real date: 2026-02-31`, or is null. Comments are numbered oldest first.

## Importing

- The project starts private, whatever `isPublic` says. Ids are new; each story's old id is kept in its `imported` history row.
- Requesters, owners, comment authors and the people in history match the new project's members by email. The importer is the
  only member at that point, so everyone else stays as text in the story's `imported` row, and their history keeps their name.
- Older versions let a release have a `deadline` that is no real date, such as 2026-02-31. The import leaves out just that date,
  counts it in the result line and keeps it as text in the story's `imported` row.
- A number in `blockedBy` that isn't in the file, or that would make stories wait for each other, is left out.
- Agents in history and `startedBy` match your API keys by name; anyone else's keep their name in history. A name doesn't prove
  whose agent it was, so the card of a story started before the import shows the agent without a person.
- Stories go up in chunks that fit a Worker request, like the Pivotal CSV import. If a chunk fails the half-made project is
  deleted. One story can carry up to 2,000 comments and 6,000 history rows. For a story with more, the export leaves out its
  oldest `position` rows first.
- A file with a newer `version` than this server knows is refused. Unknown fields are ignored and the settings, `epics`, `owners`, `blockedBy`,
  `pivotalId`, `finishedAt` and `githubLogin` have defaults, so adding a field keeps version 1; renaming, removing or changing the meaning of one bumps it.
