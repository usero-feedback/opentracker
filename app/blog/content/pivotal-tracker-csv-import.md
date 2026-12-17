Pivotal Tracker shut down on 30 April 2025. I started using it when I worked with Pivotal Labs in 2020 and kept using it right up
to the end. A lot of teams exported their projects to CSV before it closed, and then the file sat in a downloads folder because
there was nowhere obvious to load it.

opentracker reads that CSV now. On the new project page, click "Start from a Pivotal Tracker export" and pick the file. The
project name comes from the file name and you see the story, label and comment counts before you hit Import. Then you land on the
board.

## What comes across?

Most of the board. Icebox stories stay in the icebox, in the order you left them. Current and backlog keep Pivotal's order, sorted
by the iteration Tracker had each story in. Accepted stories land in Done with their real accept date.

Iterations keep the length and the weekday your Pivotal ones had. Velocity starts at the average points from your last 3 finished
iterations, the same way Tracker worked it out, and once you finish iterations here it's worked out from those instead. Releases
keep their deadlines. Labels get created, and p0 and p1 stories get the priority flag.

## What about points?

opentracker only has 1, 2, 4 and 8. Tracker let each project pick a scale and a lot of teams ran 0, 1, 2, 3, 5, 8. Anything off
the scale rounds **up**, so a 3 becomes a 4 and a 5 becomes an 8. Zero-point stories come in unestimated. A story whose estimate
changed keeps a note of the original number, and once the import finishes the board tells you how many changed.

## Who wrote that comment?

Your old teammates don't have accounts here, so each comment starts with the author's name and the date from the export. Owners,
requester, tasks, blockers, pull requests and git branches go into a short section at the bottom of the description, with the
Pivotal story ID and link. The link is dead now that pivotaltracker.com is gone, but the ID is handy for searching old commit
messages.

## What doesn't come across?

Epics only bring their label, since there are no epics here. Attachments aren't in the CSV. Story history and reviews are gone as
well.

If the file is broken or isn't a Tracker export, you get an error with the row number before anything is saved. Big projects go up
in batches, so a backlog of a few thousand stories is fine.

I'm curious how many of those exports are still sitting in downloads folders.
