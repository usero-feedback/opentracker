# Commits and pull requests that move stories

Write a story's number in square brackets in a commit message or pull request and GitHub tells the board: the story moves, and gets
a comment with a link. This is GitHub calling opentracker. For opentracker calling your own URL, see [webhooks.md](webhooks.md).

## Syntax

It is Pivotal Tracker's, so old habits work.

| In the message                   | What happens to story 12                                                        |
| -------------------------------- | ------------------------------------------------------------------------------- |
| `[Finishes #12] Round tax`       | Finished. Also `finish`, `finished`, `fix`, `fixes`, `fixed`, `complete`, `completes`, `completed` |
| `[Delivers #12]`                 | Delivered. Also `deliver`, `delivered`                                          |
| `[#12] Round tax`                | Linked, and started if it was unstarted                                         |

- Any case, and the word can come after the number: `[#12 fixed]`.
- Several stories in one bracket: `[Finishes #12 #13]`. For different words, use two brackets: `[Finishes #12] [Delivers #13]`.
- The brackets are required. `Fixes #12` without them is GitHub's own way to close issue 12, which is rarely story 12.
- The bracket holds only the word and the numbers. `[WIP #12]` does nothing, and neither does a markdown link like `[#12](...)`.
- A revert (`Revert "[Finishes #12] Round tax"`) links the story without moving it, also when it is merged or squashed.
- Code between backticks and HTML comments are skipped, in commit messages and pull requests, so either can explain the syntax.

A story only moves forward. An accepted or delivered story stays where it is, a rejected one can be finished again, and one in the
icebox moves when you finish or deliver it but not when you only name it. A number no story has is ignored.

A closed story stays closed, whatever the commit or pull request says: someone decided against it, and a commit shouldn't undo that
unseen. It still gets the comment and the link, so whoever looks can reopen it.

Old Pivotal ids work too: `[Finishes #187000109]` finishes the story imported from there. A story whose own number that is comes
first, and when two stories carry the same Pivotal id it is the one with the lowest number here, as with `/pivotal/187000109`.

Two things differ from Pivotal: only pushes to the default branch count (below), and finishing a chore finishes it instead of
accepting it, as on this board.

## Set it up

1. As an owner, open Settings on the board and turn on GitHub commits. It shows what to put in each box on GitHub. The secret is
   shown once.
2. On GitHub, open the repository's Settings, Webhooks, Add webhook. Paste both, and set the content type to `application/json`.
3. Choose "Let me select individual events", tick Pushes and Pull requests, and add it.

GitHub sends a ping straight away; the board's Settings then shows when it came and whether it worked. Several repositories, or a
whole organisation, can use the same URL and secret.

New secret replaces the secret at once, so paste the new one into every repository. Turn off stops everything until it is turned on
again, with a new secret.

## Which pushes count

Pushes to the repository's default branch, except the first push of a new branch and force pushes. Work on a branch counts when it is
merged, or sooner through its pull request. So rebasing or force pushing a branch, or pushing one full of old commits, changes
nothing.

Each commit counts once per story, however often it arrives: on other branches, with a merge, from a fork, or because someone
pressed Redeliver.

One push leaves one comment per story, with up to 20 of its commits. A push that names more than 40 stories moves the 40 named most
recently and says so in Settings.

## Pull requests

The same words work in the title or the body, when the pull request is opened and again when it is merged. The story gets one
comment, and the pull request becomes its proof link if it has none.

- A draft counts once it is marked ready for review.
- On opening, one counts if its branch is in the repository itself, or if GitHub calls its author an owner, collaborator or member of
  the organisation. A member counts even without push access to that repository.
- Anyone else's counts only when someone merges it. Otherwise any stranger could move the stories of a public repository.
- Merging takes a stranger's words as they are, in the pull request and in its commits, so read them for brackets first. History
  credits whoever merged; the comment names the author.

## Who did it

History and comments show the GitHub login that pushed, opened or merged, like "octocat (GitHub)". It isn't matched to anyone on the
board, so nobody becomes the story's owner. API answers give it `actorType` `github`, and webhooks `actor.type` `github`.

The comment has the commit's short id, first line and author name. Anything in it that looks like markup, a mention or an email
address is made harmless first.

## On a public board

Visitors see that a story was mentioned on GitHub, once however often it was, and nothing the commits or pull requests said, who
wrote them or where they are. A proof link
into a repository GitHub calls private is hidden from them too. Everyone on the project sees all of it.

## When something doesn't move

- **Nothing received yet**, and GitHub's Recent Deliveries shows 401: the secret doesn't match. Make a new one and paste it again.
- **Settings says to set the content type:** GitHub's form offers another one first. Choose `application/json`.
- **Settings says stories were not updated:** press Redeliver on that delivery in GitHub. What already worked isn't repeated.
- **It worked, but the story is where it was:** check the branch, the brackets, and that the story isn't further along already.
- **Settings says "Not finished":** the work was cut off halfway. Press Redeliver. For the first minute and a half after a delivery
  Settings says "arrived" instead, since it may still be moving stories.
- **GitHub says 429:** the project had more than 120 deliveries in a minute, or a body over 256 KB came from an address that had just
  sent 60 bad signatures. Press Redeliver a minute later.

- **GitHub says 413:** the push was over 1 MB, which takes several hundred commits or very many changed files. None of its stories
  moved, Settings doesn't show it, and Redeliver won't help. Move them on the board. If it was a merged pull request, the stories in
  its title and body did move, since GitHub sends that separately.

GitHub never sends a failed delivery again by itself.

## Self-hosting

The secret isn't stored. It is worked out from a random value in the database and your `SESSION_SECRET`, so a copy of the database
can't sign a delivery. Changing `SESSION_SECRET` therefore changes every project's secret, and each owner has to make a new one.
