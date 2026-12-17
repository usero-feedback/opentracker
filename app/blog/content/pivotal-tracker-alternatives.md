Pivotal Tracker shut down on 30 April 2025. VMware Tanzu, part of Broadcom by then,
[announced the end of life](https://web.archive.org/web/20250307000000/https://www.pivotaltracker.com/blog/2024-09-18-end-of-life)
on 18 September 2024 and gave everyone until the end of April to export. The CSV export left out attachments and story history.

I'd used Tracker since 2020, when I worked with Pivotal Labs, and kept using it right up to the end. Then I went looking for a
replacement like everyone else. Most "Pivotal Tracker alternatives" lists are a dozen general project tools. I wanted to know
which ones work the way Tracker did.

What was Tracker doing that the others might not?

Mostly the planning. Tracker averaged the points you accepted over your last three iterations, called that your velocity, and
split the backlog into future iterations that each fit it
([Tracker's help page](https://web.archive.org/web/20250120000000/https://www.pivotaltracker.com/help/articles/understanding_velocity)).
Nobody dragged stories into sprints. You reordered the backlog and the dates moved.

Two smaller things too. The icebox held ideas that weren't planned and didn't count toward anything. And a story went started,
finished, delivered, then someone accepted or rejected it. Only accepted points counted toward velocity.

## Shortcut

Shortcut goes after Tracker users directly. It has a [Pivotal Tracker import page](https://shortcut.com/import/pivotal-tracker)
and an MIT licensed [import tool](https://github.com/useshortcut/api-cookbook) (they call it alpha). Estimates, epics, iterations
and a velocity chart are all there.

Iterations are where it differs. You create them, or an
[automation](https://www.shortcut.com/help/fields-and-features/automations) creates future ones and moves unfinished stories
forward when one ends. Nothing fills an iteration up to your velocity. The default workflow is Backlog, Unstarted, Started, Done,
so there's no deliver and accept step unless you add custom states.

Free for up to 10 users, and Team is $8.50 per user per month on the [pricing page](https://shortcut.com/pricing) (yearly billing,
as far as I can tell from the toggle).

## Linear

Linear calls iterations [cycles](https://linear.app/docs/use-cycles). They run 1 to 8 weeks, Linear creates the upcoming ones for
you, and open issues roll over when a cycle closes.

Linear gets closer than most on velocity. Cycles that haven't started show a capacity dial, "calculated from the velocity of the
previous three completed cycles". That's Tracker's formula. Linear shows you the number and you still choose what goes in each
cycle. There's no icebox (triage and the backlog cover some of it) and no deliver and accept step.

Linear's `@linear/import` CLI reads a Pivotal Tracker CSV, but only chores, features and bugs. The free plan covers 250 issues and
2 teams, and Basic is $10 per user per month billed yearly ([pricing](https://linear.app/pricing)).

## Jira

Jira can be configured into almost anything. Sprints are planned by hand, with a velocity report to help you guess. On Jira Cloud
Premium and Enterprise, plans have an
[auto-scheduler](https://support.atlassian.com/jira-software-cloud/docs/how-does-the-auto-scheduler-in-advanced-roadmaps-work)
that uses capacity and velocity to place work into future sprints. Of these four, that's the nearest thing to Tracker's automatic
planning. It skips the active sprint, and it's only on the top two plans.

There's no Pivotal importer on Jira Cloud ([the open request](https://jira.atlassian.com/browse/JRACLOUD-66863)), so it's CSV.
Free for up to 10 users.

## GitHub Projects

If your code is on GitHub already, this is the cheapest move. Projects has an
[iteration field](https://docs.github.com/en/issues/planning-and-tracking-with-projects/understanding-fields/about-iteration-fields)
with any length and breaks, and it creates the first three iterations for you. I couldn't find anything about velocity or
capacity. The iteration is a field you set on each item yourself.

## Open source Pivotal Tracker clones

[Fulcrum](https://github.com/fulcrum-agile/fulcrum) was the original open source Tracker clone, a Rails app. It's archived now and
the README says "This project is no longer maintained."

[cm42-central](https://github.com/Codeminer42/cm42-central) from Codeminer42 is a Fulcrum fork that's still going, with commits
through 2025. It's AGPL, Rails and Docker Compose, and the README calls velocity "the key managerial element". If you want to
self-host on your own servers with Docker, start here.

Two newer ones turned up while I was checking. [StoryTracker](https://github.com/keksworks/storytracker) (Kotlin and Svelte, with
a Docker image and a hosted version) started in November 2025, and [tatsumaki](https://github.com/shwld/tatsumaki) (Apache 2.0,
Cloudflare Workers and D1, forecasts the backlog from velocity) started in June 2026. Both have single digit stars on GitHub and I
haven't run either.

[Plane](https://github.com/makeplane/plane) and [Taiga](https://github.com/taigaio/taiga-back) are much bigger open source project
tools. Plane has cycles, with auto-scheduling on its paid Business plan, and Taiga has sprints, points and burndown charts. I
couldn't find velocity-based planning in either.

[bye-tracker.net](https://bye-tracker.net) keeps a list of teams building Tracker successors, and the
[Ask HN thread](https://news.ycombinator.com/item?id=44784619) from August 2025 has plenty of opinions on them.

## opentracker

This one's mine, so read this part with that in mind. [opentracker](https://github.com/usero-feedback/opentracker) is MIT licensed
and copies Tracker's board: icebox, backlog, current iteration and done. Stories are 1, 2, 4 or 8 points, the backlog splits into
iterations at your velocity, and stories go started, finished, delivered, then accepted or rejected. There's a free hosted version
at [tracker.usero.io](https://tracker.usero.io), and an MCP server so coding agents can pick up stories. If you kept your Tracker
CSV export, it can [start a project from it](/blog/pivotal-tracker-csv-import).

It has real limits. It only runs on Cloudflare Workers with a D1 database, so there's no Docker image and no Postgres. Velocity
averages your accepted points over the last three iterations like Tracker's did, but there's no team strength setting. A project
has one owner, no team members. And it's young. The public repo started in September 2026 and I'm the main user. More on running
it in [the self-hosting post](/blog/open-source-pivotal-tracker).

## Side by side

|                 | Plans iterations from velocity        | Icebox                 | Deliver and accept | Open source   | Free                 |
| --------------- | ------------------------------------- | ---------------------- | ------------------ | ------------- | -------------------- |
| Pivotal Tracker | Yes, automatically                    | Yes                    | Yes                | No            | Shut down 2025       |
| Shortcut        | No, velocity chart only               | No                     | Custom states      | Importer only | Up to 10 users       |
| Linear          | Shows capacity, you fill the cycle    | No, triage and backlog | No                 | No            | 250 issues, 2 teams  |
| Jira            | Auto-scheduler on Premium, Enterprise | No                     | Custom workflow    | No            | Up to 10 users       |
| GitHub Projects | No                                    | No                     | No                 | No            | Yes                  |
| opentracker     | Yes, automatically                    | Yes                    | Yes                | MIT           | Hosted, or self-host |

Prices and plans checked on 17 December 2026.

If you landed somewhere that plans the weeks for you, [open an issue](https://github.com/usero-feedback/opentracker/issues) and
tell me about it. I'd like to try it.
