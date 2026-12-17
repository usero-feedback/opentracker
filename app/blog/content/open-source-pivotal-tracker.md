When Pivotal Tracker's end of life was announced in September 2024, the
[Hacker News thread](https://news.ycombinator.com/item?id=41591622) had people asking "Can they open source it?" and "What's the
best, open source equivalent?". It shut down on 30 April 2025 and the code never came out. So I rebuilt the parts I used every day
and put them on GitHub under MIT.

It's called [opentracker](https://github.com/usero-feedback/opentracker). You can use the hosted version at
[tracker.usero.io](https://tracker.usero.io) for free, or run your own copy. If you kept your CSV export from Tracker, you can
[start a project from it](/blog/pivotal-tracker-csv-import).

![An opentracker board: the current iteration with Accept, Reject, Deliver and Finish buttons, a release marker, the next iteration and the icebox](/imgs/opentracker-screenshot.jpg)

## How do you run it?

It's a React Router app on Cloudflare Workers with a D1 database (Cloudflare's SQLite). Locally that's four commands:

```sh
npm ci
cp .dev.vars.example .dev.vars   # set SESSION_SECRET, everything else is optional
npx wrangler d1 migrations apply leantracker --local
npm run dev
```

The board is then at `http://localhost:5173`. Sign up, create a project and start adding stories.

To put it on your own Cloudflare account, create the database, paste its id into `wrangler.jsonc`, set the one secret and deploy:

```sh
npx wrangler d1 create leantracker
npx wrangler d1 migrations apply leantracker --remote
npx wrangler secret put SESSION_SECRET
npm run deploy
```

`SESSION_SECRET` is the only thing it needs. Email, Sentry and analytics are optional and stay off until you set their keys. The
[README](https://github.com/usero-feedback/opentracker#readme) has the full list, and Cloudflare's free tier covers it.

The catch is that Cloudflare is the only option. There's no Docker image and no Postgres, so if you need it on your own servers,
[cm42-central](https://github.com/Codeminer42/cm42-central) is the open source Tracker clone that runs in Docker.

## What's the same as Tracker?

The board layout is Tracker's. Current iteration, backlog and icebox, with done stories tucked away. The columns say when work
happens and the state lives on the story, so a story in the current iteration can be unstarted, started, finished, delivered,
accepted or rejected, each with its own button. A rejected story goes back to the top of the current iteration with its comments.

Stories are features, bugs, chores or releases. Points are 1, 2, 4 or 8, the same as Tracker's powers of 2 scale minus the 0.
Releases can have a deadline, and the marker says At Risk or Overdue when the iterations ahead of it say you'll miss it. Tracker's
[release markers](https://web.archive.org/web/2025/https://www.pivotaltracker.com/help/articles/organizing_releases) turned red
for the same reason.

The part I missed most is there. Velocity is the points you accepted, averaged over your last three iterations, and the backlog
splits itself into iterations that fit it. Drag a story up and the ones below it can slip into the next iteration. There's a
velocity report with your accepted points per iteration, and you can type your own velocity on the board if the average is off.
I wrote more about
[how Tracker's velocity worked](/blog/pivotal-tracker-velocity-iterations) and where opentracker differs.

## What's different?

It has an MCP server. Coding agents (Claude Code, Cursor, anything that speaks MCP over HTTP) can list stories, pick one up, mark
it started, leave notes and mark it finished. Delivering and accepting stays with a person. I use it this way every day, and it's
how opentracker itself gets built. There's a REST API too.

## What's missing?

A fair bit, and I'd rather say it up front.

There's no team strength setting, and velocity always averages three iterations. Tracker let you pick anywhere from one to four.

A project has one owner, with no team members, story owners or requesters. There are no epics, file attachments or project history
either.

It's also young. The public repo started in September 2026 and I'm the main user, so the paths I use are solid and the rest less
so.

Issues and PRs are welcome on [GitHub](https://github.com/usero-feedback/opentracker), small ones especially. If something you
relied on in Tracker isn't here, an issue saying what it was and how you used it helps me most.
