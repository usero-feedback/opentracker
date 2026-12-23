# Webhooks

A webhook is a URL that gets a signed JSON `POST` when something changes in a project, whoever made the change: a person on the
board, an agent over MCP, the REST API, or a commit on GitHub. To have commits move stories, see [github.md](github.md).

Project owners add them under Settings, Outgoing webhooks, up to 10 per project and 3 per host. The signing secret (`whsec_...`) is shown once, when you
add the URL. The URL must be `https` and on the public internet; a local dev server also takes `http` and `localhost`.

## Events

| Event                 | Sent when                                                                                  |
| --------------------- | ------------------------------------------------------------------------------------------ |
| `story.created`       | A story is added, or moved here from another project                                       |
| `story.updated`       | Any field changes except the state                                                         |
| `story.state_changed` | The state changes; `changes` also lists anything else the same request changed             |
| `story.deleted`       | A story is deleted or moved to another project. `story` is how it was before that          |
| `comment.added`       | A comment is added, including the one a reject with a reason leaves                        |
| `epic.changed`        | An epic is added, renamed, described, moved or deleted                                     |
| `import`              | Stories are imported. `import.stories` is how many; a large import sends a few of these |
| `batch` | One request made more than 50 events. The first 50 are sent, then this one for the rest |

One request sends at most one event per story, plus one per comment. Moving a story within its column sends nothing; the story's history keeps it.
Someone leaving, being removed or becoming a viewer sends a `story.updated` for each unaccepted story they come off.

## Payload

```json
{
  "event": "story.state_changed",
  "at": "2026-12-18T09:12:44.120Z",
  "project": { "id": "clxyz123abc", "name": "Acme web" },
  "actor": { "type": "person", "name": "ana", "person": "Ana Lopez" },
  "story": {
    "number": 42,
    "id": "0b6f3c1e-7d0a-4c55-9b39-2f6f0f4f9a11",
    "title": "Charge tax on invoices",
    "type": "feature",
    "state": "started",
    "points": 2,
    "labels": ["billing"],
    "owners": ["ana@example.com"],
    "url": "https://tracker.usero.io/tracker/clxyz123abc?story=42"
  },
  "changes": [
    { "field": "state", "from": "unstarted", "to": "started" },
    { "field": "owner", "from": null, "to": "ana@example.com" }
  ]
}
```

- `actor.type` is `person`, `agent` (an API key, by its name), `import` or `github` (whoever pushed or merged, by their login).
- `actor.person` is what the board calls whoever did it, or whose agent did: the name they chose on their profile, or the part of
  their email before the `@` without one or once they are off the project. It is null for `import` and `github`.
- `story` is the story once the request has finished. It is left out of `epic.changed`, `import` and `batch`.
- `changes` is on `story.updated`, `story.state_changed` and `epic.changed`. Story fields are `title`, `description`, `type`,
  `points`, `priority`, `deadline`, `blockedReason`, `proofUrl`, `state`, `label`, `owner`, `requester` and `blocker`. Each
  label, owner or blocker (a story it waits for, as `TR-12`) added is its own entry with `from: null`; each one removed has `to: null`.
- `state` is `unscheduled` (the icebox), `unstarted`, `started`, `finished`, `delivered`, `accepted`, `rejected` or `closed` (it won't
  be done). Closing with a comment sends `story.state_changed`, then `comment.added`; reopening is a change from `closed`.
- A story that waits for another sends nothing when that one is accepted or closed and unblocks it: the `story.state_changed` of the
  other story is the event.
- `comment.added` also has `comment: { id, content }`.
- `epic.changed` has `epic: { id, name, description, url }`. Its fields are `created`, `name`, `description`, `position` (1 is the
  top) and `deleted`.
- `batch` has `batch: { events, stories }`: how many events were left out, and the numbers of up to 50 stories they were about.
- Story owners are emails. Everyone else but `actor.person` is the part of their email before the `@`.

## Check the signature

`x-opentracker-signature` is `sha256=` and the hex HMAC-SHA256 of the raw body, keyed with the whole secret, `whsec_` included.
Check it against the bytes you received, before parsing them.

```js
import { createHmac, timingSafeEqual } from 'node:crypto'
import { createServer } from 'node:http'

function isFromOpentracker(body, header, secret) {
	const expected = Buffer.from(`sha256=${createHmac('sha256', secret).update(body).digest('hex')}`)
	const given = Buffer.from(header ?? '')
	return given.length === expected.length && timingSafeEqual(given, expected)
}

createServer(async (request, response) => {
	const chunks = []
	for await (const chunk of request) chunks.push(chunk)
	const body = Buffer.concat(chunks)
	if (!isFromOpentracker(body, request.headers['x-opentracker-signature'], process.env.WEBHOOK_SECRET)) {
		response.writeHead(401).end()
		return
	}
	response.writeHead(204).end()
	const { event, story } = JSON.parse(body)
	console.log(event, story?.title)
}).listen(3000)
```

## Delivery

Events go out as soon as the change is saved, and a slow or broken receiver never holds up the board. Answer with any 2xx within
10 seconds. Anything else, redirects included, is tried again after 1 second and then 5 seconds. Timeouts may get only two tries.
Every try sends the same body, so a repeat has the same signature.

Events from one request arrive in order. Events from different requests can overtake each other; sort by `at` if that matters.

One request has about 25 seconds to send all its events, so a slow receiver can miss the end of a large one. Settings then shows
how many were not sent. They don't count as failures.

Settings shows how the last delivery went; click it for the webhook's last 20, each with its time, event and the status or error
its last try got. Bodies are not kept. After 20 requests in a row whose last delivery failed, the webhook is turned off until
an owner enables it again.

A project can make 600 deliveries an hour, tries included. Past that, Settings shows "Paused: too many deliveries" and nothing is
sent until the next hour starts.

Events that failed every try, or came while a webhook was off or paused, are not sent later.
