# opentracker API

REST endpoints for integrating external applications with opentracker. Most agent workflows should use the MCP server instead (see
the README); these endpoints exist for plain HTTP callers. To hear about changes instead of asking for them, add a webhook
([docs/webhooks.md](docs/webhooks.md)).

## Authentication

All API requests require authentication using an API key in the `Authorization` header:

```
Authorization: Bearer YOUR_API_KEY
```

### API keys

Keys are managed under Profile (`/profile`), in the "Connect an agent" section. You can hold several at once (one per agent or
integration is a good habit). Click "Create a key and copy the command" and take the `lt_...` key from the command: it is shown
once and only a hash is stored. Rename a key in the same list to change the name cards and history show for it. Revoke one if it
leaks; the others keep working.

## Base URL

- Hosted: `https://tracker.usero.io`
- Self-hosted: wherever you deployed it
- Local: `http://localhost:5173`

## Endpoints

### GET /api/projects

List every project the key's user is a member of, newest first, with their role on it (`owner`, `member` or `viewer`).

**Request:**

```bash
curl -X GET https://tracker.usero.io/api/projects \
  -H "Authorization: Bearer YOUR_API_KEY"
```

**Response:**

```json
{
	"projects": [
		{
			"id": "clxyz123abc",
			"name": "My Project",
			"role": "owner"
		},
		{
			"id": "clxyz456def",
			"name": "Another Project",
			"role": "viewer"
		}
	]
}
```

### GET /api/projects/:projectId

One project, with the key user's `role` and its story counts per state. `velocity` is the points per iteration its board plans
with now; `initialVelocity` is what it started with, used until accepted stories give an average.

```bash
curl https://tracker.usero.io/api/projects/clxyz123abc \
  -H "Authorization: Bearer YOUR_API_KEY"
```

```json
{
	"id": "clxyz123abc",
	"name": "My Project",
	"role": "owner",
	"isPublic": false,
	"velocity": 14,
	"initialVelocity": 10,
	"iterationLengthDays": 7,
	"pointScale": "powers",
	"pointValues": [0, 1, 2, 4, 8],
	"estimateBugsAndChores": false,
	"createdAt": "2026-12-01T09:00:00.000Z",
	"url": "https://tracker.usero.io/tracker/clxyz123abc",
	"storiesByState": { "unscheduled": 12, "started": 2, "accepted": 40 }
}
```

### GET /api/projects/:projectId/stories

A project's stories in board order, without comments: work in progress, then unstarted, then the icebox.

```bash
curl "https://tracker.usero.io/api/projects/clxyz123abc/stories?state=started&label=backend&limit=20" \
  -H "Authorization: Bearer YOUR_API_KEY"
```

| Parameter | Default | Description                                                                                        |
| --------- | ------- | -------------------------------------------------------------------------------------------------- |
| `query`   | -       | A whole search, as on the board: `label:billing state:started` ([docs/search.md](docs/search.md))  |
| `state`   | -       | `unscheduled`, `unstarted`, `started`, `finished`, `delivered`, `accepted`, `rejected` or `closed` |
| `type`    | -       | `feature`, `bug`, `chore` or `release`                                                             |
| `label`   | -       | Exact label name                                                                                   |
| `search`  | -       | Text in the title or description, any case, or an id (below); `query` looks in comments too        |
| `owner`   | -       | Email of someone on the project, or `me` for the key's user                                        |
| `limit`   | `50`    | 1 to 200                                                                                           |
| `offset`  | `0`     | Stories to skip                                                                                    |

Accepted stories are left out unless you ask for `state=accepted`, and closed ones, which won't be done, unless you ask for
`state=closed`. Stories are closed and reopened on the board or with the MCP `update_story` tool.

`query` takes the board's search syntax, up to 500 characters, and the other parameters narrow it further. With words in it, the
stories that have them in the title come first, then label names, descriptions and comments; a query of keywords only is in board
order. Accepted stories it asks for (`includedone:true`, `state:accepted` or an id) come after every open one, ranked the same way
and then newest first; otherwise the answer has `acceptedNotShown`, how many more match. `state:closed` or an id asks for closed
ones, which come after those; `closedNotShown` counts the rest. A query for too much at once is a 400. Its words are looked for in
comments too, with what GitHub commits and pull requests said, so `query=round_tax` finds the stories whose commits name it. In
`query` and `search`, `%` and `_` are themselves.

```bash
curl -G https://tracker.usero.io/api/projects/clxyz123abc/stories \
  --data-urlencode 'query=label:billing state:started,finished -type:chore "card payments"' \
  -H "Authorization: Bearer YOUR_API_KEY"
```

With `state`, or `state:` in the `query`, `acceptedNotShown` and `closedNotShown` can be 0 even though such stories match.

When nothing matches the `query` and the other parameters, `stories` is empty and `near` may have what a close word finds. A word
is only swapped when no story in the project has it, so `near` is null when there were matches, when nothing was close, and when a
story with the word was left out by its state or your other parameters. It holds the first 10, or `limit` if that is lower; for
all of them, send `near.query` as `query` with the same other parameters, from `offset` 0, as the order differs. Such a request
does more work than one that finds something. Shortened here: the answer has its other fields too, and each story is whole.

```json
{
	"stories": [],
	"totalCount": 0,
	"near": {
		"query": "blocker",
		"replaced": [{ "typed": "bloker", "searched": "blocker" }],
		"stories": [{ "number": 42, "title": "Name the blocker on a card" }],
		"totalCount": 1,
		"acceptedNotShown": 0,
		"closedNotShown": 0
	}
}
```

`pivotalId` is the story's id in Pivotal Tracker, or null when it didn't come from there. A `search` that is only an id, such as
`187000109`, `#187000109` (`%23187000109` in a URL) or `TR-12`, puts the story with that number first, then any with that Pivotal
id, accepted, closed or neither, then stories with it in their text. The other filters still apply.

```json
{
	"stories": [
		{
			"id": "0b6f3c1e-7d0a-4c55-9b39-2f6f0f4f9a11",
			"number": 42,
			"pivotalId": "187000109",
			"title": "Add user authentication",
			"description": "Implement OAuth2 login flow",
			"type": "feature",
			"state": "started",
			"points": 2,
			"priority": false,
			"iteration": 3,
			"deadline": null,
			"acceptedAt": null,
			"blocked": true,
			"blockedReason": null,
			"blockedBy": [{ "id": "5a1d7c22-90be-4f0e-8d35-0c1f2b7f6a01", "number": 38, "title": "Session store", "state": "started" }],
			"startedAt": "2026-12-18T09:12:44.120Z",
			"startedBy": "Claude Code",
			"requestedBy": "ana",
			"requestedByName": "Ana Lopez",
			"owners": ["ana@example.com"],
			"ownerNames": ["Ana Lopez"],
			"proofUrl": null,
			"rejectionReason": null,
			"labels": ["backend"],
			"commentCount": 1,
			"createdAt": "2026-12-17T10:00:00.000Z",
			"updatedAt": "2026-12-18T09:12:44.120Z",
			"url": "https://tracker.usero.io/tracker/clxyz123abc?story=42",
			"projectedDate": null
		}
	],
	"totalCount": 1,
	"returned": 1,
	"offset": 0,
	"hasMore": false,
	"nextOffset": null
}
```

`blockedReason` is a typed note, `blockedBy` the stories it waits for, accepted and closed ones included. `blocked` is true while
there is a note or a story in `blockedBy` whose `state` isn't `accepted` or `closed`. `query=is:blocked` finds them.

`requestedByName` and `ownerNames` (in the order of `owners`) are the names people chose on their profile, or the part of the
email before the `@` for someone without one and for anyone who isn't on the project now. Two people can have the same name.
`requestedBy` is always the part of the email.

While `hasMore` is true, ask again with `offset` set to `nextOffset`.

On a release that isn't accepted, closed or in the icebox, `projectedDate` (`YYYY-MM-DD`) is the last day of the iteration it
lands in at the current velocity.

### GET /api/projects/:projectId/stories/:storyId

One story by its `id` (not its number): every field above, its comments oldest first, and `history`, its newest 20 changes plus
its newest 5 moves up or down the list, together newest first. `history` has the fields that
[activity](#get-apiprojectsprojectidactivity) has, and `position` for a move up or down its list: `oldValue` is where it stood,
such as `below #12 Fix login`, and `newValue` where it went, such as `up, above #5 Add tax`. Moves by the same person or key
within 10 minutes, with nothing else changed between them, are one entry.

```bash
curl https://tracker.usero.io/api/projects/clxyz123abc/stories/0b6f3c1e-7d0a-4c55-9b39-2f6f0f4f9a11 \
  -H "Authorization: Bearer YOUR_API_KEY"
```

The response is the story, plus:

```json
{
	"comments": [
		{
			"id": "clc1",
			"content": "Half done",
			"author": "ana",
			"authorName": "Ana Lopez",
			"agent": "Claude Code",
			"createdAt": "2026-12-18T09:20:00.000Z"
		}
	],
	"history": [
		{
			"at": "2026-12-18T09:12:44.120Z",
			"actor": "Claude Code",
			"actorType": "apiKey",
			"person": "Ana Lopez",
			"field": "state",
			"oldValue": "unstarted",
			"newValue": "started"
		}
	]
}
```

A comment's `authorName` is its author's name, by the same rule as `requestedByName`, and `agent` the API key that wrote it for
them: null when they wrote it themselves, when the key was revoked, and on comments from before 23 December 2026.

### GET /api/stories

Where stories stand now, by their `id`s: 1 to 50, separated by commas. For an app that keeps the ids of stories it created and
wants to know what became of them. A story keeps its `id` when it moves to another project, and has a new `number` and `url`
there.

```bash
curl "https://tracker.usero.io/api/stories?ids=0b6f3c1e-7d0a-4c55-9b39-2f6f0f4f9a11" \
  -H "Authorization: Bearer YOUR_API_KEY"
```

```json
{
	"stories": [
		{
			"id": "0b6f3c1e-7d0a-4c55-9b39-2f6f0f4f9a11",
			"projectId": "clxyz123abc",
			"number": 12,
			"title": "Charge tax on invoices",
			"state": "accepted",
			"acceptedAt": "2026-12-24T11:02:00.000Z",
			"url": "https://tracker.usero.io/tracker/clxyz123abc?story=12"
		}
	]
}
```

`acceptedAt` is when it was accepted, null on a story that isn't. They come in no particular order. A story that was deleted, or
is in a project the key's user isn't on, is left out.

### GET /api/projects/:projectId/activity

Every change to the project's stories, newest first. `limit` is 1 to 200, default 50.

```bash
curl "https://tracker.usero.io/api/projects/clxyz123abc/activity?limit=50" \
  -H "Authorization: Bearer YOUR_API_KEY"
```

```json
{
	"activity": [
		{
			"id": "cmxevent1",
			"story": {
				"id": "0b6f3c1e-7d0a-4c55-9b39-2f6f0f4f9a11",
				"number": 42,
				"title": "Add user authentication",
				"url": "https://tracker.usero.io/tracker/clxyz123abc?story=42"
			},
			"at": "2026-12-18T09:12:44.120Z",
			"actor": "Claude Code",
			"actorType": "apiKey",
			"person": "Ana Lopez",
			"field": "state",
			"oldValue": "unstarted",
			"newValue": "started"
		}
	],
	"nextCursor": "2026-12-18T09:12:44.120Z_cmxevent1"
}
```

- For the next page, pass `nextCursor` as `cursor`. It is null on the last page.
- `actorType` is `person`, `apiKey` (by its name), `import` or `github` (whoever [pushed or merged](docs/github.md), by their
  login).
- `person` is who made the change, by the same rule as `requestedByName`; for `apiKey`, whose key it was. It is null for `github`
  and `import`, for a key that was revoked, and for an agent's changes from before a JSON import.
- `field` is `created`, `title`, `description`, `type`, `points`, `priority`, `deadline`, `blockedReason`, `proofUrl`, `state`,
  `label`, `owner`, `requester`, `project` (moved from another project), `imported` or `blocker` (a story it waits for, as
  `TR-12`). Values are text, cut at 500 characters.
- Comments and deleted stories are not in it. A [webhook](docs/webhooks.md) sends both.
- Moves up or down a list are not in it either; they are in each story's `history`. A move between the icebox and the backlog is a
  `state` change.

### POST /api/projects/:projectId/stories

Create a new story in a project.

**Request:**

```bash
curl -X POST https://tracker.usero.io/api/projects/clxyz123abc/stories \
  -H "Authorization: Bearer YOUR_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{
    "title": "Add user authentication",
    "description": "Implement OAuth2 login flow",
    "type": "feature",
    "labels": ["backend", "security"]
  }'
```

**Request Body:**

| Field         | Type     | Required | Default     | Description                                         |
| ------------- | -------- | -------- | ----------- | --------------------------------------------------- |
| `title`       | string   | Yes      | -           | Story title                                         |
| `description` | string   | No       | `""`        | Story description                                   |
| `type`        | string   | No       | `"feature"` | Story type: `feature`, `bug`, `chore`, or `release` |
| `labels`      | string[] | No       | `[]`        | Array of label names (must exist in project)        |
| `points`      | number   | No       | unestimated | A value on the project's point scale (Settings)     |

**Response:**

```json
{
	"id": "s1701234567890",
	"number": 42,
	"url": "https://tracker.usero.io/tracker/clxyz123abc?story=42",
	"title": "Add user authentication"
}
```

**Response Fields:**

| Field    | Type   | Description                                  |
| -------- | ------ | -------------------------------------------- |
| `id`     | string | Unique story ID                              |
| `number` | number | Story number within the project              |
| `url`    | string | Direct link to view the story in opentracker |
| `title`  | string | Story title                                  |

**Notes:**

- Stories created via API are placed in the **Icebox** (unscheduled state)
- Labels that don't exist in the project will be ignored; create them with the MCP `create_label` tool
- To create a story straight into a state other than the icebox, use the MCP `create_story` tool with `state`
- `points` off the project's scale, or on a bug or chore when the project doesn't estimate them, returns a 400 that lists the
  allowed values
- Story numbers are auto-incremented per project

## Error Responses

### 400 Bad Request

```json
{
	"error": "Validation error",
	"details": [
		{
			"code": "too_small",
			"minimum": 1,
			"type": "string",
			"path": ["title"],
			"message": "Title is required"
		}
	]
}
```

A GET with a parameter it doesn't know gets this too.

### 401 Unauthorized

```json
{
	"error": "Unauthorized. Please provide a valid API key in the Authorization header."
}
```

### 403 Forbidden

```json
{
	"error": "You are a viewer on this project, so you can read it but not change it."
}
```

Creating a story needs the owner or member role; a viewer's key gets this, and can use every GET. A project the key's user is not
a member of is a 404, public boards included.

### 404 Not Found

```json
{
	"error": "Project not found"
}
```

### 500 Internal Server Error

```json
{
	"error": "Internal server error"
}
```

## Example: creating a story from another app

```javascript
const TRACKER_API_KEY = process.env.TRACKER_API_KEY
const TRACKER_PROJECT_ID = process.env.TRACKER_PROJECT_ID

async function createStoryFromFeedback(feedback) {
	const response = await fetch(`https://tracker.usero.io/api/projects/${TRACKER_PROJECT_ID}/stories`, {
		method: 'POST',
		headers: {
			Authorization: `Bearer ${TRACKER_API_KEY}`,
			'Content-Type': 'application/json',
		},
		body: JSON.stringify({
			title: feedback.title,
			description: feedback.description,
			type: 'feature',
			labels: ['feedback'],
		}),
	})

	if (!response.ok) {
		const error = await response.json()
		throw new Error(error.error)
	}

	const story = await response.json()
	console.log(`Created story #${story.number}: ${story.url}`)
	return story
}
```

## Rate Limits

About 120 requests a minute per key, and 120 searches (`query` or `search`) a minute per person, whichever of their keys they use.
Past either you get a 429 with `Retry-After` in seconds.

## Support

Open an issue at https://github.com/usero-feedback/opentracker.
