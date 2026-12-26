# opentracker

Open source Pivotal Tracker.

Broadcom shut Pivotal Tracker down in April 2025. This is the same board: icebox, backlog, current iteration, done. Stories get
points on the scale you pick (linear, powers of 2 or Fibonacci), iterations of 1 to 4 weeks fill to your velocity, and a story
goes started, finished, delivered, then accepted or rejected.

A story you're not going to do can be closed, with a comment if you like. It leaves the board, counts toward nothing and keeps its
history and comments. `state:closed` in the search finds it, and reopening puts it back in the icebox.

Have a Pivotal Tracker CSV export? Pick it on the new project page and the stories, epics, labels and comments land on a new
board. Old ids keep working: search the board for `187000109` or `#187000109`, or open `/pivotal/187000109`, and you get the
story, accepted ones included. Links to Pivotal stories inside descriptions and comments point at the imported ones, unless you
untick that before importing.

Work the board from the keyboard: `j` and `k` or the arrows go from story to story, one key presses the button on the story (`s`
start, `f` finish, `d` deliver, `Shift+A` accept), and Cmd+K (Ctrl+K) finds stories, actions and your other projects. `?` on the
board lists every key and turns the single ones off.

Press `/` to search the whole project in Pivotal's syntax: `label:billing state:started`, `owner:me -type:chore`,
`"card payments" includedone:true`. The list is under All searches in the box and in [docs/search.md](docs/search.md); the MCP
server and the REST API take the same searches. The best match comes first, and `TR-12` or `#12` puts that story on top. People on
the project can also find a story by a code name in its commits, such as `round_tax`.

Your data comes back out too. The board sidebar has Export CSV (Pivotal's columns, plus Pivotal Id when stories came from there)
and Export everything (JSON): every story with its id, comments and full history, which imports back into an identical project.
The format is in [docs/export-format.md](docs/export-format.md).

Runs on Cloudflare Workers with a D1 database, free tier is enough. Hosted version at
[tracker.usero.io](https://tracker.usero.io). What's new is in the [changelog](https://tracker.usero.io/changelog).

It also has an MCP server.

Invite your team from Members in the board sidebar: type an email and pick a role. Owners manage people and sharing, members
change anything on the board, viewers read it. The invitee gets an email when email is set up (see below) and the owner always
gets a link to copy; opening it signs them up or in and lands them on the board. Each person's stories and comments show the name
they set on their profile, or the first part of their email address; names aren't unique, so Members and the people pickers show
the email too. The name is for the projects you're on: once you leave, or when a story of yours moves to a project you aren't on,
people there see the first part of your email address. Visitors to a public board see neither. Someone who leaves or becomes a
viewer stops owning the project's unaccepted stories, so others can pick them up.

A story has a requester and up to five owners, picked from the team in the open story; their initials sit on the card. Starting a
story nobody owns makes you its owner, as in Pivotal, and My work in the sidebar lists everything you own that isn't accepted yet.
A Pivotal import makes you the owner or requester where the CSV names you, and keeps other people's names in the description.

The projects page shows each project's current iteration (points accepted of planned), how many stories wait for review and how
many are blocked, with your work from every project below.

An epic is a name on a label: every story with the label is in it. Epics in the sidebar lists them in priority order, drag to
reorder, each with a bar of accepted, in progress and unstarted points. Renaming an epic renames its label; deleting one keeps the
label and its stories.

A board can be public: anyone with its link can view it read-only, and only its owners and members can change it. Owners turn it
on under Sharing in the board sidebar, or with `update_project`.

## Philosophy

Most of this is Pivotal's thinking and I haven't tried to improve on it.

The backlog is in priority order, so there's no priority field. You don't put due dates on stories either. The board works the
dates out from the points accepted in the last 3 iterations, and a release goes red when it's going to miss its deadline.

A story is done when it's accepted. An agent works under somebody's key, as that person, and it can take the top story and finish
it. Finished only means the agent thinks it's done. Somebody still has to look. I'm not great at that myself (our board had 85
finished stories and none accepted until 22 December).

There's one workflow and not many settings. If you want custom fields or your own columns, Plane or Jira will suit you better.

The rules:

1. The top story is the most important one. There's no priority field.
2. Dates come from what you've finished, not what you promised.
3. Finished isn't done. It's done when it's accepted.
4. An agent works for a person, and that person's name is on the card.
5. One way to work. No custom states, fields or columns.
6. You can take everything with you and leave.
7. Fix the bug or close it. Don't collect them.

## Connect an agent (optional)

Sign in, open `/profile` and click "Create a key and copy the command". The key (`lt_...`) is shown once; make one per machine or
agent. The command looks like this:

```sh
claude mcp add --transport http tracker https://your-tracker.example.com/mcp --header "Authorization: Bearer lt_..."
```

Any MCP client that speaks streamable HTTP works the same way (Cursor, OpenCode). The tools are `list_projects`, `list_stories`,
`my_work`, `get_story`, `get_plan`, `next_story`, `create_story`, `update_story`, `reorder_story`, `add_comment`, `list_labels`,
`create_label`, `list_epics`, `create_epic`, `update_epic`, `move_story`, `create_project` and `update_project`. A key acts as you
on every project you are a member of, with your role there, so a viewer's key reads but cannot write. `get_plan` gives the agent
the iterations and dates the board shows, with each release against its deadline, and `reorder_story` changes them. `update_story`
handles the state changes: `started` when the agent begins (the card shows whose agent it is, the API key's name and how long ago,
and a story with no owners becomes the key user's), `owners` to set who is doing it, `finished` when the work is done with
`proofUrl` set to the PR or preview link (shown on the card beside Accept and Reject), `blockedBy` to name the stories it waits
for until they are accepted or closed, `closed` with a `comment` when it won't be done (`unscheduled` reopens it), and the agent
leaves its notes with `add_comment`. To work the board in a loop, the agent calls `next_story` (rejected stories first, with the
reviewer's `rejectionReason`, then the top of the queue, skipping stories a teammate owns and those waiting for another story,
started for it so two agents never take the same one), does the work, marks it `finished` and calls `next_story` again; `my_work`
lists its own work across every project. Delivered, accepted and rejected are the review steps a human usually takes on the board;
a reject can carry a one-line reason, saved as a comment. Every change to a story is kept in its history, which `get_story`
returns and the open story shows, with a revert on changes to its fields, state and labels. Details, transport and the env var
config in [docs/mcp.md](docs/mcp.md).

A REST API reads projects, stories and activity and creates stories, with the same keys: see [API.md](API.md). Webhooks send a
project's changes to your own URL as signed JSON, see [docs/webhooks.md](docs/webhooks.md).

## Connect GitHub (optional)

As in Pivotal, a commit or pull request that says `[Finishes #12]` finishes story 12, `[Delivers #12]` delivers it and `[#12]`
links it, each with a comment and a link on the story. Old Pivotal ids work there too. An owner turns it on under Settings and
pastes the URL and secret into a GitHub webhook. The syntax, which pushes count and what visitors to a public board see are in
[docs/github.md](docs/github.md).

## Run it locally

Needs Node 22.19 or newer.

```sh
npm ci
cp .dev.vars.example .dev.vars   # set SESSION_SECRET; everything else is optional
npx wrangler d1 migrations apply leantracker --local
npm run dev
```

The dev server is at http://localhost:5173. Sign up there, create a project and an API key, and point the `claude mcp add` line
above at `http://localhost:5173/mcp`.

`npm run dev:tunnel` is the same server behind a named cloudflared tunnel (used for the hosted dev instance).

After a Prisma schema change, delete `node_modules/.vite` before restarting the dev server: the Cloudflare Vite plugin caches the
old Prisma client, and the board returns 500 or 503 until it's rebuilt.

## Deploy to your own Cloudflare

```sh
npx wrangler d1 create leantracker
# paste the database_id into wrangler.jsonc (d1_databases) and set routes to your domain, or delete routes to use workers.dev
# set placement there to the region nearest your database, or to { "mode": "smart" }; ours is Oregon, and far from your data every page is slow
npx wrangler d1 migrations apply leantracker --remote
npx wrangler secret put SESSION_SECRET
npm run deploy
```

Your copy has no analytics and no feedback widget, and sends nothing to us. To add your own, set `GOOGLE_ANALYTICS_ID`,
`CLOUDFLARE_WEB_ANALYTICS_TOKEN` or `USERO_CLIENT_ID`. The ids in `hosted-site.json` are used on tracker.usero.io only.

Optional secrets (`wrangler secret put`): `SES_AWS_ACCESS_KEY_ID` and `SES_AWS_SECRET_ACCESS_KEY` for email, `GOOGLE_CLIENT_ID`
and `GOOGLE_CLIENT_SECRET` for Google sign-in (see below), `SENTRY_DSN`, `GOOGLE_ANALYTICS_API_SECRET`. Optional vars in
`wrangler.jsonc`: `DASHBOARD_URL`, `EMAIL_FROM`, `ADMIN_EMAIL`.

The privacy policy at `/privacy` and its footer link are for tracker.usero.io only. They disappear once `routes` in
`wrangler.jsonc` is your own domain or gone, so publish your own policy if you need one.

Email sends project invites (from `EMAIL_FROM`, the moment the owner invites), password reset links and admin notifications (new
signups and the like, to `ADMIN_EMAIL`). Leave `EMAIL_FROM` or the SES keys unset and it logs instead of sending; invites still
work through the link the Members page shows. `EMAIL_FROM` takes a bare address or a named one
(`opentracker <notifications@usero.io>`), and local dev (`ENVIRONMENT` dev or local) never sends.

"Forgot password?" on the login page needs that email setup and is hidden without it; `npm run dev` shows it and logs the link. A
link works once, for an hour, and asking again replaces it. The last one an address can get in a day works for 24 hours. Setting
the password logs out every other browser, deletes the account's API keys, cancels its unaccepted invites and disconnects Google,
because someone else may have had the address before. To use Google again, continue with Google and enter the new password once.
Projects stay.

## Sign in with Google (optional)

Without both keys the button is hidden and email and password work as usual.

1. In the [Google Cloud console](https://console.cloud.google.com/auth/clients), create an OAuth client of type Web application.
2. Add the redirect URI `https://your-tracker.example.com/auth/google/callback`, and `http://localhost:5173/auth/google/callback`
   for local dev. It must match the address people use exactly.
3. On the consent screen, add the scopes `openid` and `email`, then publish the app so anyone can sign in.
4. Set both keys: `npx wrangler secret put GOOGLE_CLIENT_ID` and `npx wrangler secret put GOOGLE_CLIENT_SECRET`, or put them in
   `.dev.vars` for local dev.

If an account with that email already exists, the person enters its password once to connect Google. With a Gmail or Google
Workspace address they can also connect without the password: that removes it, deletes the account's API keys, cancels the invites
it sent that nobody has accepted and logs out every other browser. Projects stay, with their people and webhooks. For any other
address Google can't prove who owns it today, so they need the password, or a new one through "Forgot password?".

## Migrations

Edit `prisma/schema.prisma`, then:

```sh
npx wrangler d1 migrations create leantracker <name>
npx prisma migrate diff --from-local-d1 --to-schema-datamodel ./prisma/schema.prisma --script --output migrations/<NNNN_name>.sql
npx wrangler d1 migrations apply leantracker --local
npx prisma generate
```

The CI workflow applies migrations to the remote database on push to `main`. By hand:

```sh
npx wrangler d1 migrations apply leantracker --remote
```

`npm run cf-typegen` regenerates the binding types after changing `wrangler.jsonc`.

Pull request previews upload a Worker version with `wrangler versions upload`, which can't apply a Durable Object migration. A PR
opened before `main` deploys a new one (a new `migrations` tag in `wrangler.jsonc`) fails its preview upload until `main` has
deployed it; rerun the preview job after that.

## Status

Early. One person uses it daily, so the paths I hit are solid and the ones I don't are less so. Expect rough edges around
multi-user projects and anything I have not needed yet. Issues and PRs welcome, small ones especially.

## Built by Usero

opentracker is built by [Usero](https://usero.io), the user feedback tool. The feedback widget in the corner of the hosted version
is ours. Your own deployment doesn't have it unless you set `USERO_CLIENT_ID`.

## License

MIT, see `LICENSE`.
