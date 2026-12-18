# Webhooks

A webhook is a URL that gets a signed JSON `POST` when something changes in a project, whoever made the change: a person on the
board, an agent over MCP, or the REST API.

Project owners add them under Settings, Webhooks, up to 10 per project. The signing secret (`whsec_...`) is shown once, when you
add the URL. The URL must be `https` and on the public internet; a local dev server also takes `http` and `localhost`.

## Events

| Event                 | Sent when                                                                                  |
| --------------------- | ------------------------------------------------------------------------------------------ |
| `story.created`       | A story is added                                                                           |
| `story.updated`       | Any field changes except the state                                                         |
| `story.state_changed` | The state changes; `changes` also lists anything else the same request changed             |
| `story.deleted`       | A story is deleted or moved to another project. `story` is how it was before that          |
| `comment.added`       | A comment is added, including the one a reject with a reason leaves                        |
| `epic.changed`        | An epic is added, renamed, described, moved or deleted                                     |
| `import`              | Stories are imported. `import.stories` is how many; a large import is sent in a few batches |

One request sends at most one event per story, plus one per comment. Dragging a story within its column sends nothing.

## Payload

```json
{
  "event": "story.state_changed",
  "at": "2026-12-18T09:12:44.120Z",
  "project": { "id": "clxyz123abc", "name": "Acme web" },
  "actor": { "type": "person", "name": "ana" },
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

- `actor.type` is `person`, `agent` (an API key, by its name) or `import`.
- `story` is the story once the request has finished. It is left out of `epic.changed` and `import`.
- `changes` is on `story.updated`, `story.state_changed` and `epic.changed`. Story fields are `title`, `description`, `type`,
  `points`, `priority`, `deadline`, `blockedReason`, `proofUrl`, `state`, `label`, `owner`, `requester` and `project`. Each label
  or owner added is its own entry with `from: null`; each one removed has `to: null`.
- `comment.added` also has `comment: { id, content }`.
- `epic.changed` has `epic: { id, name, description, url }`. Its fields are `created`, `name`, `description`, `position` (1 is the
  top) and `deleted`.
- Story owners are emails. Everyone else is the part of their email before the `@`.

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

Settings shows how the last delivery went. After 20 failed deliveries in a row the webhook is turned off until an owner enables it
again. Events from while it was off, and ones that failed every try, are not sent later.
