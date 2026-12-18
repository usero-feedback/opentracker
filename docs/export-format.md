# Full project export (JSON)

Export everything (JSON) in the board sidebar downloads one file, `<Project_name>_<yyyymmdd>_<hhmm>.json`. Only the project
owner can download it (`GET /tracker/<projectId>/export.json`, anyone else gets a 404). Importing it on the new project page
gives an identical project: same story numbers, order, states, iterations, labels, comments and history.

Validation lives in `app/utils/project-export/format.ts` (zod); this page and that file must agree.

## Shape

```json
{
  "format": "opentracker-export",
  "version": 1,
  "exportedAt": "2026-12-18T09:00:00.000Z",
  "project": { "id", "name", "velocity", "velocityOverride", "iterationLength", "nextStoryNumber", "isPublic", "createdAt" },
  "labels": [{ "id", "name", "color" }],
  "stories": [
    {
      "id", "number", "type", "title", "description", "state", "points", "priority", "iteration", "position",
      "labels": ["label name"],
      "deadline", "blockedReason", "proofUrl", "requester", "startedBy",
      "createdAt", "updatedAt", "acceptedAt", "startedAt",
      "comments": [{ "id", "author", "body", "createdAt" }],
      "history": [{ "at", "actor", "actorType", "field", "from", "to" }]
    }
  ]
}
```

- Times are ISO 8601 in UTC. `null` means none.
- `project.createdAt` is the start of iteration 1, so `iteration` numbers line up after an import.
- `type`: feature, bug, chore, release. `state`: unscheduled (icebox), unstarted, started, finished, delivered, accepted,
  rejected. `points`: 1, 2, 4, 8 or null. `deadline` (YYYY-MM-DD) is for releases only.
- `labels` on a story are names from the top-level `labels` list, sorted.
- `startedBy` is the API key name of the agent that started the story. `requester` and comment `author` are null until
  projects have members.
- Stories are in number order, one per line. Comments and history are oldest first.

## History

One row per change to one field. `from` and `to` are text, `null` meaning none.

- `actorType`: `person` (`actor` is their email), `agent` (`actor` is the API key name) or `import` (a Pivotal CSV import).
- `field`: created, title, description, type, points, priority, deadline, blockedReason, proofUrl, state, label (added is
  null → name, removed is name → null), project (moved between projects), imported.
- `imported`: the story came from a JSON import; `from` is its id in the exported project.

## Importing

- The project starts private, whatever `isPublic` says. Ids are new; each story's old id is kept in its `imported` history row.
- History actors match by email (you) or API key name (your keys); anyone else keeps their name and kind.
- Stories go up in chunks that fit a Worker request, like the Pivotal CSV import. If a chunk fails the half-made project is
  deleted. One story can carry up to 2,000 comments and 6,000 history rows.
- A file with a newer `version` than this server knows is refused. Unknown fields are ignored, so adding a field keeps
  version 1; renaming, removing or changing the meaning of one bumps it.
