<!--
The public changelog, shown on /changelog and in its feed.
Shipped something people will notice? Add a line under today's date, newest date first:

## 2026-12-31

- What they can do now, or what stopped going wrong. One line, no code words, only once it's live.
-->

## 2026-12-27

- Work the board without the mouse. Go from story to story with j and k or the arrows, and open one with Enter.
- One key presses the button on the story with the blue ring: s starts it, f finishes, d delivers, Shift+A accepts, r rejects. A
  number sets its points and p sends it to the backlog.
- Cmd+K, or Ctrl+K, finds stories and opens your other projects. It has all those actions too, with their keys beside them.
- Press ? to see every key, or to turn the single keys off.
- On a computer, what you search for shows in a short list under the box, with the board still there.
- Search puts the best match first: words in the title, then labels, descriptions and comments.
- If nothing matches, search tries the nearest word from your titles and says so. Type recipt and you get receipt.
- Search for TR-12 and story 12 comes up first.
- Coding agents get the better order and the nearest word too.

## 2026-12-24

- Close a story you won't do, alone or with a comment saying why. Search still finds it, and you can reopen it.
- Boards open more than twice as fast, and show at once that they're opening.
- Big boards are ready sooner on a slow connection.
- A letter typed by accident on a story's State, Points or Type no longer changes it.
- A deleted story no longer flashes back on the board.

## 2026-12-23

- Set the name your team sees, on your profile page. History and comments now say whose agent it was as well.
- Block a story with other stories, or with a note. A story stops blocking once it's accepted. A note stays until you remove it.
- Small grey text, labels and buttons are easier to read. A label in any colour, even black or navy, now shows up on its card.

## 2026-12-22

- Sign up and log in with Google. If you already have an account, you connect the two once.
- Forgot your password? Get an email with a link to set a new one. Your API keys stop working when you do, so your agents need new
  ones.
- A new password logs out your other browsers.
- Changing your email no longer means setting a new password as well.
- Commits and pull requests on GitHub can move stories. Write [Finishes #12] in one and story 12 is finished, with a comment
  linking to it. Turn it on in Settings.
- The search box covers the whole project and takes Pivotal's syntax: label:billing, owner:sam, "exact phrase", -word, OR.
- On projects you're in, search also finds words from a pull request's title or the first line of a commit.
- Search for an old Pivotal story number and the imported story comes up, accepted ones too. The old numbers also work in commits.
- When you import from Pivotal, links between your stories open them here instead of on Pivotal.
- Coding agents can read the plan: what lands in which iteration, and which releases are running late. They can also reorder the
  backlog and set a release's deadline.
- When an agent is working on a story, its card says whose agent it is. The public still only sees "agent".
- Move stories with the keyboard. Space picks one up, the arrows move it, Space drops it.
- A story you drag lands next to the ones you saw, even if an agent is moving stories there at the same time.
- Move a story twice in a row and it goes straight to where you put it. The second move used to wait for the first to save.
- A story's history says who moved it up or down the list, you or an agent, and which story it went next to.
- On a slow computer, a new story no longer blinks out while it's saving.
- If your connection drops as you save, what you typed is still there. You could get an error page instead.
- Settings keeps what you typed, and asks before you leave with unsaved changes.
- An epic's bar only fills with accepted work. What's in progress is a faint tint.
- Long words, labels and emails wrap instead of running off the screen.
- tracker.usero.io has a privacy page: what's stored about you, who else gets it and how to get it deleted.
- If you host your own copy, it no longer comes with our analytics and feedback widget. Add your own if you want them.

## 2026-12-21

- When two people save the same title at the same moment, one is kept and the other person is told, with theirs saved as a draft.
  The later one used to win without a word.
- If you undo an edit while it's still saving, it stays undone.
- Signing up no longer sends your email address to Google Analytics. Invite links and board names stay out of it too.
- Login and signup are stricter about where they send you next.

## 2026-12-19

- What you type in a story is still there after going back, reloading or closing the tab. If someone changed the same text while
  you were gone, you see both and pick one.
- A half-written comment waits for you too.
- New comments show up in the story you have open, without moving what you're typing.
- The browser's Back button closes the open story before it leaves the board.
- A link to a story always opens that story, however long the board is.
- When someone leaves a project or becomes a viewer, their unaccepted stories go back up for grabs.
- If the board can't reload, what you had stays on screen and it tries again.

## 2026-12-18

- Invite your team. Type an email and pick owner, member or viewer.
- Stories have a requester and up to five owners, with their initials on the card. My work lists everything you own that isn't
  accepted yet.
- Epics, in the order you put them, each with a bar for how far along it is.
- Releases show the date they'll land at your current velocity, in red if that's past the deadline. Epics show when their last
  planned story lands.
- Every change to a story is in its history, with who and when, and you can revert it.
- Stories save each field as you leave it, so there's no Save button. Esc undoes what you just typed.
- Project settings: iterations of 1 to 4 weeks, the day they start, your point scale and how velocity gets averaged.
- The projects page shows each project's current iteration, what's waiting for review and what's blocked, with your own work from
  all of them underneath.
- A Pivotal Tracker import brings your epics, and makes you the owner of the stories with your name on them.
- Export everything to one JSON file, comments and history included. Import it and you get the same project back.
- Webhooks tell your other tools when a story, comment or epic changes, and the REST API can read projects and stories.
- Every column has its own box for adding a story, and icebox stories have a Plan button that puts them at the top of the backlog.
- Connecting a coding agent is one button now. It makes a key and copies the command to run.
- Boards with thousands of stories open a lot faster. Long lists show 200 at a time.
- If a change can't be saved you get told, and the card goes back to what's saved.

## 2026-12-17

- Start a project from your Pivotal Tracker CSV export. Stories, labels, comments and velocity come across.
- The board updates by itself when an agent or another tab changes something.
- Make a board public and anyone with the link can read it, without being able to change anything.
- Export a project to CSV, in Pivotal's own columns.
- Tick off a checklist in a story's description. The card shows how many are done.
- Mark a story as blocked and say why. It shows in red on the card.
- Rejecting a story asks for a reason and keeps it as a comment.
- Coding agents can pick up the next story by themselves, rejected ones first. The card shows which agent has it and links to the
  pull request.
- Burndown and burnup charts in the velocity report.
- Velocity comes from the points you accepted in the last 3 iterations, or you can set it yourself.
- Keyboard shortcuts. Press ? on the board to see them.
- Cards land where you drop them, and selecting text in a title no longer drags the card.
- The + on Current adds to Current. It was adding to the icebox.
- Copy link to story opens the right story.
- Adding a label no longer closes the story and loses what you typed, and you can make a new label right there.
- Your comment shows up as soon as you add it, instead of the next time you open the story.

## 2026-09-12

- First public version. It's the Pivotal Tracker board, open source: icebox, backlog, current iteration and done, planned from
  your velocity. Coding agents can work from it over MCP, and you can host it yourself.
