Pivotal Tracker shut down on 30 April 2025. VMware Tanzu, part of Broadcom by then,
[announced the end of life](https://web.archive.org/web/20250307000000/https://www.pivotaltracker.com/blog/2024-09-18-end-of-life)
on 18 September 2024 and gave everyone until the end of April to export. The CSV export left out attachments and story history.

I'd used Tracker since 2020, when I worked with Pivotal Labs, and kept using it right up to the end. Then I went looking for a
replacement like everyone else. Most "Pivotal Tracker alternatives" lists are a dozen general project tools. They skip the small
teams who set out to rebuild Tracker itself, and [bye-tracker.net](https://bye-tracker.net) lists 16 of those. I wanted to know
which ones work the way Tracker did, and which are still around.

What was Tracker doing that the others might not?

Mostly the planning. Tracker averaged the points you accepted over your last three iterations, called that your velocity, and
split the backlog into future iterations that each fit it
([Tracker's help page](https://web.archive.org/web/20250120000000/https://www.pivotaltracker.com/help/articles/understanding_velocity)).
Nobody dragged stories into sprints. You reordered the backlog and the dates moved.

Two smaller things too. The icebox held ideas that weren't planned and didn't count toward anything. And a story went started,
finished, delivered, then someone accepted or rejected it. Only accepted points counted toward velocity.

What do people leaving Tracker ask for? I read the [Ask HN thread](https://news.ycombinator.com/item?id=44784619) from August 2025
and the community Discord linked from bye-tracker.net. Velocity planning comes up most, then speed (several people said Tracker
felt instant and Linear and Jira don't). After that it's trust. When the bye-tracker list was retested in August 2025, a lot of
the successors lost data or broke on basic actions in the first minute (I haven't retested them all myself), and teams that had
just lost Tracker didn't want to move twice. So export and an API come up again and again.

Statuses and prices below are from each product's own site on 17 and 18 December 2026.

## Built to replace Tracker

### LiteTracker

[LiteTracker](https://litetracker.com) calls itself "the direct replacement for Pivotal Tracker". It's built by Kolosek, who say
they'd used Tracker since 2013. Its [help page](https://litetracker.com/help/articles/planning_with_velocity/) says it uses
velocity to plan future iterations in the backlog, and it has the icebox and the Start, Finish, Deliver, Accept buttons. The
Pivotal import brings over epics, labels and history, and there are API tokens and an MCP server.

It isn't open source. Free covers unlimited users but only 150 stories, and Pro is $10 per seat per month billed yearly ($14
monthly).

### Velocity Tracker

[Velocity Tracker](https://velocitytracker.co) is in open beta and free until that ends. It plans iterations from a 3-iteration
rolling average and has the icebox and the full started, finished, delivered, accepted or rejected flow. Only features take points
(Tracker's default too). It imports a Pivotal CSV, exports to CSV whenever you like, and has an MCP server so agents can claim
stories.

There are no prices on the site yet, so I can't tell you what it costs after the beta.

### BARD Tracker

[BARD Tracker](https://bardtracker.com) is a Rails app from a small team. Its public roadmap marks velocity planning, a Current
and Backlog split, and Pivotal CSV import and export as done. Accept and reject buttons and a REST API are still on the to-do
list. Free for one person, then $8 per active member per month.

### Tracker Boot

[Tracker Boot](https://trackerboot.com) defines velocity the way Tracker did, as the average points accepted over a set of
iterations, and plans from it. Its iteration mockup shows Deliver and Accept. On top of that it has iteration analytics and an AI
teammate called Tobi, which is in free beta. The whole product is free for now and pricing is "coming soon". I couldn't find an
icebox or a Pivotal import on its homepage.

### lanesPM

[lanesPM](https://lanes.pm) works offline ("never lose a single keystroke") and plans cycles for you, updating them as things
change. bye-tracker.net lists it as a closed beta, and the site now has a sign-up form. Points and an icebox aren't on the
homepage, so I can't say how close it gets.

### The rest of the list

These were on bye-tracker.net. I couldn't find enough on their sites to compare them properly.

- [StoryTime](https://storytime.team) offers early access to "founding teams". Its homepage doesn't mention points or velocity,
  and one of its builders said on HN in August 2025 that it didn't have points or all of Tracker's states yet.
- [Halyard](https://www.halyard.io) has a waitlist. Its homepage mentions an icebox and team velocity for planning sprints.
- [Raak](https://raak.dev) calls itself "the fastest issue tracker" and has a demo you can open without an account. It's free for
  fair use, hosted in Amsterdam, and has export and a REST API. Nothing public mentions velocity or an icebox.
- [Flo](https://getflo.com) blocked my requests, so I couldn't check it. bye-tracker.net lists it as a closed beta.
- [Brooklyn Tracker](https://www.brooklyntracker.com) timed out or returned a gateway error every time I tried on 18 December.
- [planisphere](https://planisphere.dev) now says only "Something new is being charted". The list says it was last updated in
  December 2024.
- OKnext (oknext.io) and pivotalreplacement.com no longer resolve, and [kempt](https://kempt.dev) says "Coming soon".

## General project tools

What if you'd rather move somewhere big? These four come up most.

### Shortcut

Shortcut goes after Tracker users directly. It has a [Pivotal Tracker import page](https://shortcut.com/import/pivotal-tracker)
and an MIT licensed [import tool](https://github.com/useshortcut/api-cookbook) (they call it alpha). Estimates, epics, iterations
and a velocity chart are all there.

Iterations are where it differs. You create them, or an
[automation](https://www.shortcut.com/help/fields-and-features/automations) creates future ones and moves unfinished stories
forward when one ends. Nothing fills an iteration up to your velocity. The default workflow is Backlog, Unstarted, Started, Done,
so there's no deliver and accept step unless you add custom states.

Free for up to 10 users, and Team is $8.50 per user per month on the [pricing page](https://shortcut.com/pricing) (yearly billing,
as far as I can tell from the toggle).

### Linear

Linear calls iterations [cycles](https://linear.app/docs/use-cycles). They run 1 to 8 weeks, Linear creates the upcoming ones for
you, and open issues roll over when a cycle closes.

Linear gets closer than most on velocity. Cycles that haven't started show a capacity dial, "calculated from the velocity of the
previous three completed cycles". That's Tracker's formula. Linear shows you the number and you still choose what goes in each
cycle. There's no icebox (triage and the backlog cover some of it) and no deliver and accept step.

Linear's `@linear/import` CLI reads a Pivotal Tracker CSV, but only chores, features and bugs. The free plan covers 250 issues and
2 teams, and Basic is $10 per user per month billed yearly ([pricing](https://linear.app/pricing)).

### Jira

Jira can be configured into almost anything. Sprints are planned by hand, with a velocity report to help you guess. On Jira Cloud
Premium and Enterprise, plans have an
[auto-scheduler](https://support.atlassian.com/jira-software-cloud/docs/how-does-the-auto-scheduler-in-advanced-roadmaps-work)
that uses capacity and velocity to place work into future sprints. Of the general tools, that's the nearest thing to Tracker's
automatic planning. It skips the active sprint, and it's only on the top two plans.

There's no Pivotal importer on Jira Cloud ([the open request](https://jira.atlassian.com/browse/JRACLOUD-66863)), so it's CSV.
Free for up to 10 users.

### GitHub Projects

If your code is on GitHub already, this is the cheapest move. Projects has an
[iteration field](https://docs.github.com/en/issues/planning-and-tracking-with-projects/understanding-fields/about-iteration-fields)
with any length and breaks, and it creates the first three iterations for you. I couldn't find anything about velocity or
capacity. The iteration is a field you set on each item yourself.

## Open source

[Fulcrum](https://github.com/fulcrum-agile/fulcrum) was the original open source Tracker clone, a Rails app. It's archived now and
the README says "This project is no longer maintained."

[cm42-central](https://github.com/Codeminer42/cm42-central) from Codeminer42 is a Fulcrum fork and the oldest project on
bye-tracker.net, which dates it to 2011. It's AGPL, Rails and Docker Compose, and the README calls velocity "the key managerial
element". The last commit on its main branch was in August 2025, and the hosted site bye-tracker.net links to no longer resolves,
so plan on running it yourself.

[StoryTracker](https://github.com/keksworks/storytracker) is MIT licensed, Kotlin and Svelte on Postgres, with a Docker image and
a free hosted copy at [storytracker.dev](https://storytracker.dev). The README describes a flow style where you work the next
story in the backlog, with velocity and estimated dates tracked for you. The repo started in November 2025 and had commits this
month.

[tatsumaki](https://github.com/shwld/tatsumaki) (Apache 2.0, Cloudflare Workers and D1, forecasts the backlog from velocity)
started in June 2026. It and StoryTracker both have single digit stars on GitHub, and I haven't run either.

[Plane](https://github.com/makeplane/plane) and [Taiga](https://github.com/taigaio/taiga-back) are much bigger open source project
tools. Plane has cycles, with auto-scheduling on its paid Business plan, and Taiga has sprints, points and burndown charts. I
couldn't find velocity-based planning in either.

## opentracker

This one's mine, so read this part with that in mind. [opentracker](https://github.com/usero-feedback/opentracker) is MIT licensed
and copies Tracker's board: icebox, backlog, current iteration and done. Stories are 1, 2, 4 or 8 points, the backlog splits into
iterations at your velocity, and stories go started, finished, delivered, then accepted or rejected. There's a free hosted version
at [tracker.usero.io](https://tracker.usero.io).

You can invite people as members or viewers, or make a board public, and everyone's board updates live. Each story keeps a history
of its changes and you can revert any of them. If you kept your Tracker CSV export, it can
[start a project from it](/blog/pivotal-tracker-csv-import), and you can export a project back out whenever you want. Coding
agents can pick up stories over MCP.

It has limits. Self-hosting means Cloudflare Workers with a D1 database, so there's no Docker image and no Postgres. Epics and
attachments aren't there yet, and neither is Tracker's team strength setting. And it's young. The public repo started in September
2026 and I'm the main user. More on running it in [the self-hosting post](/blog/open-source-pivotal-tracker).

## Side by side

|                  | Plans iterations from velocity        | Icebox                 | Deliver and accept | Open source   | Free                 |
| ---------------- | ------------------------------------- | ---------------------- | ------------------ | ------------- | -------------------- |
| Pivotal Tracker  | Yes, automatically                    | Yes                    | Yes                | No            | Shut down 2025       |
| LiteTracker      | Yes, automatically                    | Yes                    | Yes                | No            | Up to 150 stories    |
| Velocity Tracker | Yes, automatically                    | Yes                    | Yes                | No            | During the beta      |
| Shortcut         | No, velocity chart only               | No                     | Custom states      | Importer only | Up to 10 users       |
| Linear           | Shows capacity, you fill the cycle    | No, triage and backlog | No                 | No            | 250 issues, 2 teams  |
| Jira             | Auto-scheduler on Premium, Enterprise | No                     | Custom workflow    | No            | Up to 10 users       |
| GitHub Projects  | No                                    | No                     | No                 | No            | Yes                  |
| opentracker      | Yes, automatically                    | Yes                    | Yes                | MIT           | Hosted, or self-host |

If you landed somewhere that plans the weeks for you, or I got your product wrong,
[open an issue](https://github.com/usero-feedback/opentracker/issues) and tell me. I'd like to try it.
