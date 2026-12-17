Ask people what they miss about Pivotal Tracker and a lot of them say the same thing: it planned the iterations for you. You never
sat in a sprint planning meeting dragging tickets into a box. You put stories in order, pointed them, and Tracker told you which
week each one would land.

I used it from 2020 until it shut down on 30 April 2025, and I rebuilt it as
[opentracker](https://github.com/usero-feedback/opentracker), so I've had to work out exactly how it did that. The quotes below
are from Tracker's own help pages, archived, since pivotaltracker.com is gone.

## What was velocity?

Velocity was the number of points your team accepted per iteration, averaged over the last few. In Tracker's words, it was
"designed to automatically plan your iterations for you based on the average amount of story points you complete over a
predetermined number of iterations"
([understanding velocity](https://web.archive.org/web/20250120000000/https://www.pivotaltracker.com/help/articles/understanding_velocity)).
The default was three iterations, and you could pick anywhere from one to four. A new project started at a velocity of 10.

Only accepted stories counted. Finished or delivered wasn't enough, someone had to press Accept. The
[velocity chart](https://web.archive.org/web/2025/https://www.pivotaltracker.com/help/articles/analytics_velocity_chart) bars were
"the total number of points for accepted stories".

There was a team strength setting too. If half the team was away, you set the iteration to 50% and Tracker scaled its points back
up to a full week, so a holiday didn't drag your velocity down. An iteration at 0% was left out completely.

## How did the backlog plan itself?

This is the bit I've found hardest to get anywhere else. Once Tracker had a velocity, "each subsequent iteration in the Backlog
automatically contains only the stories with a total point value, that fits within the current project velocity"
([backlog to current flow](https://web.archive.org/web/20250430000000/https://www.pivotaltracker.com/help/articles/backlog_to_current_flow)).

Say you'd accepted 8, 12 and 10 points in the last three weeks. Velocity is 10. Your backlog, in order, is 4, 2, 2, 1, 4 and 8
points. Tracker fills the first week with 4, 2, 2 and 1 (9 points, the next 4 won't fit), the second with 4, and the third with
the 8.

Move the 8 to the top and every date below it changes. Have a slow week and velocity drops, and the whole backlog stretches out. A
release marker in the backlog
[turned red](https://web.archive.org/web/2025/https://www.pivotaltracker.com/help/articles/organizing_releases) when the
iterations ahead of it said you'd miss its deadline.

Anything in the current iteration that wasn't accepted by the end "rolled over" into the next one. You could turn off automatic
planning, but only for the current iteration. Future iterations in the backlog were always planned by velocity.

## Why weren't bugs and chores pointed?

By default you couldn't estimate them, and the
[planning docs](https://web.archive.org/web/20250120000000/https://www.pivotaltracker.com/help/articles/planning_with_velocity)
said "we strongly discourage turning on bug and chore estimating. You cannot turn it off later." The way I understood it, velocity
was meant to count new features delivered, and bugs and chores were the cost of delivering them. A team buried in bugs saw its
velocity fall.

Points came in three scales: linear (0, 1, 2, 3), Fibonacci (0, 1, 2, 3, 5, 8) and powers of 2 (0, 1, 2, 4, 8). Iterations were
one week by default, up to four.

## Could you override it?

Sort of. There was a velocity override, but Tracker was clear that "you can't manually set your own velocity". The override only
let you see what the backlog would look like at a different number, for you, until you reloaded the page.

## How does opentracker do it?

The splitting works the same way. Stories in the current iteration and backlog fill each iteration in order until the next one
would go over velocity. Unestimated stories count as 0. A story bigger than your velocity gets an iteration to itself. Iterations
are 7 days by default, and you can pick anything from 1 to 30 days when you create the project.

Points are 1, 2, 4 or 8, Tracker's powers of 2 without the 0. There's a velocity report with accepted points per iteration and
your average over the last three.

The number comes from the same place as Tracker's: the points you accepted, averaged over your last three finished iterations. A
new project plans at 10, same as Tracker, until its first iteration with accepted work is over. If three finished iterations in a
row have nothing accepted, it goes back to that starting number instead of 1. You can also type your own velocity on the board.
Unlike Tracker's override, that one saves, and clearing it goes back to the average.

What's still missing is team strength, and the average always covers three iterations where Tracker let you pick one to four. If
you used Tracker's velocity heavily and have opinions on how it should work, the
[issues on GitHub](https://github.com/usero-feedback/opentracker/issues) are open. You can also see the splitting for yourself on
the [home page](/), or try it on a free board at [tracker.usero.io](https://tracker.usero.io).
