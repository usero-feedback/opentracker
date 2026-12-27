# Search

The board's search box, `query` in the MCP tool `list_stories` and `query` in `GET /api/projects/:projectId/stories` take the same
searches. The syntax is Pivotal Tracker's, from the keyword tables on its "Advanced search" help page as the
[Internet Archive kept it](http://web.archive.org/web/20250120130603/http://www.pivotaltracker.com/help/articles/advanced_search/).

A search covers the whole project and puts the best match first: stories with every word in the title, then those that need a
label's name too, then the description, then comments. Ties are in board order: Current, Backlog, Icebox. A search of keywords
only (`label:billing state:started`), `name:` words or exclusions is all ties, so it is in board order.

Accepted stories, when asked for, come after every open one, and closed ones after those, however well they match. Each of the two
is ranked the same way, with the newest accepted or last changed first in a tie. When more than 1,000 of one match, those are only
newest first.

| Type                             | Finds                                                                                                 |
| -------------------------------- | ----------------------------------------------------------------------------------------------------- |
| `card payments`                  | Stories with both, each in the title, description, a comment or a label's name, inside other words too |
| `"card payments"`                | The exact phrase                                                                                      |
| `-card`                          | Stories without it. `-` works in front of every term and of parentheses                               |
| `card OR invoice`                | Either. `AND` is assumed. They rank equally and group from the left; use parentheses to group yourself |
| `name:card`                      | Only in the title (`title:` too)                                                                      |
| `label:billing`, `label:"a b"`   | A label with a word starting like this                                                                |
| `epic:billing`                   | The same for epics                                                                                    |
| `state:started,finished`         | `unscheduled`, `unstarted` (or `planned`), `started`, `finished`, `delivered`, `accepted`, `rejected`, `closed` |
| `type:bug,chore`                 | `feature`, `bug`, `chore`, `release`                                                                  |
| `owner:sam`, `owned_by:sam`      | A person by name, part of it, initials or email; `me` is you                                          |
| `requester:sam`, `requested_by:` | Who asked for it, the same way                                                                        |
| `mywork:`, `mywork:sam`          | What you, or they, own that is planned or under way                                                   |
| `id:12,187000109`                | Numbers here or old Pivotal ids, accepted, closed or neither                                          |
| `is:blocked`                     | Has a note on what blocks it, or waits for a story that isn't accepted or closed yet (`has:blocker` too) |
| `has:label`, `no:label`          | With or without a `label`, `epic`, `owner`, `requester`, `blocker` or `comment`; plurals work         |
| `label:""`                       | The same as `no:label`; also for epic, owner and requester                                            |
| `includedone:true`               | Accepted stories too                                                                                  |

- A person's name is the one they chose on their profile. The part of their email before the `@` finds them as well, and is all that finds
  someone who isn't on the project now.
- Accepted stories are left out, and counted, unless the search has `includedone:true`, `state:accepted` or their id.
- Closed stories are left out and counted the same way. `state:closed` or their id finds them; `includedone:true` doesn't, since they
  were never done.
- Neither is counted when the search has a `state:` that rules it out, or in MCP and REST when the `state` filter is set. The count is
  then 0 even though such stories match.
- A search that is only an id (`187000109`, `#12`, `TR-12`) puts the story with that number first, then any with that Pivotal id, then
  stories that mention it.
- Anything else before a colon is text, so `sprint:4` looks for "sprint:4". So is a value a keyword doesn't have.
- Case never matters. `50%` and `snake_case` are found as typed. `%` and `_` match any one character instead when a search has more
  than two such words, when over 200 stories or comments come close, or when over 20 stories have the word and over 20 more only come
  close.
- The comments GitHub's commits and pull requests leave are searched too, so `round_tax` or `app/tax.ts` finds the stories whose
  commits name it. They hold a commit's first line and a pull request's title, up to 200 characters, not the rest of the message.
- `search` in MCP and REST, unlike `query`, looks only in titles and descriptions. `%` and `_` work the same way there.
- A search holds about 25 words (about 14 with `*`, `[`, `@`, `&` or the like in them, about 8 in Cyrillic or Greek, where each case is
  looked for), 8 of them in an `OR` or excluded. Past that it says so.
- Someone looking at a public board without being on the project finds owners by the initials on the cards. `requester:` finds
  nothing for them, and neither does `me`. Words aren't looked for in the comments commits and pull requests leave, whose text they
  aren't shown.

## When nothing matches

When nothing matches the search and any filters sent with it, a word may be swapped for one from a title: another form of it (blocks,
blocked, blocking), or a near spelling (bloker for blocker, keybord). The answer to that search comes back in `near`, apart from the
results, with the search that was run and the words that were swapped. Running `near.query` with the same filters gives the same stories, in the usual order: `near` puts titles with the whole word first,
so "date" comes before "update" (not among more than 1,000 accepted or closed ones). MCP and REST always look for it with `query`; the board's `/tracker/:projectId/search` only with `near=1` in the address.

- A word is swapped only when no story in the project has it: not in a title, description, comment or label, in any state, whatever
  the rest of the search leaves out. A visitor's search goes by what a visitor can find, and never lets on that there is more.
- Only plain words of four letters or more are swapped. Never a quoted phrase, an excluded word, a keyword's value, a word in an
  `OR`, a number, or a code name such as `round_tax` or `roundTax`. Nor one in Chinese, Japanese, Thai and other scripts written
  without spaces. A search with more than four such words, or more than two that no story has, is left alone.
- Both words start with the same two letters and have at least four. When in doubt, nothing is offered.
- Another form is the same word with a different `s`, `es`, `ies`, `ed` or `ing`. "news" is not a form of "new", nor "settings" of "set".
- In a spelling of five to seven letters, one may be missing, extra, doubled or swapped with the next, but not changed: "price" is
  not "prize". From eight letters on, one may be changed, or two slips made with none changed: a swap and another slip, or two doubled
  letters. So "production" is not "protection", nor "conversion" "conversation". Accents don't count.
- The nearest word wins, another form before a spelling. One word is searched for, so "caching" may show "cached" and not "caches".
- Words come only from stories the search would list, from the newest 1,000 titles with a word that starts with the same two letters. On
  a big board the right word can be in an older title, and is then missed. So is one that doesn't start the title or follow a space,
  `(`, `[`, `"`, `'`, `-` or `/`, such as a word right after a curly quote, colon, full stop or comma.
- Several misspelt words in Cyrillic, Greek or another script with capitals can be more than one database statement holds, as each case
  is looked for. Nothing is offered then.
- If only an accepted or closed story has a near word, nothing is offered unless the search asks for those. `near` has its own counts of the
  accepted and closed stories it leaves out.
- `search` in MCP and REST has no near matches.

`app/utils/near-words.ts` picks the words.

## What a search costs

A search reads the project's stories, and the comments of each story whose own text and labels don't settle it, so the cost grows
with both and has no fixed ceiling. A word few stories have reads nearly every story and comment once; every word in an `OR` or
excluded can read the comments again, up to 8 times, and a word with `%` or `_` once more. Measured locally with 20,000 stories and
30,000 comments: 2,500 rows for a label and a state, 77,000 for one rare word, and 500,000 for the widest search allowed. Twice the
comments is nearly twice that. D1's free plan reads 5 million rows a day.

A search with a word in it sends two or three more queries to rank what it finds.

A search that finds nothing does more work than one that finds something, when it looks for a near match: a lookup per word if it has
filters or more than one word, one read of titles, and a second search if a word is near. At most 1,000 titles come back, but the
database may go through every story in the project to find them. Through MCP a typo is about 32 queries, and Cloudflare's free plan
allows 50 a request. Comparing the titles usually takes about 1 ms of CPU time, but a bad case took 45 ms, and the free plan gives a
request 10 ms for everything.

`list_stories` on the production build in local workerd, same board, 26 December 2026, on a Mac with other work running:

| Search                      | Typical | Slowest 1 in 10 | Slowest | Rows read |
| --------------------------- | ------- | --------------- | ------- | --------- |
| Keywords only               | 27 ms   | 33 ms           | 102 ms  | 17,000    |
| A rare word                 | 45 ms   | 56 ms           | 131 ms  | 77,000    |
| A common word               | 55 ms   | 69 ms           | 134 ms  | 72,000    |
| No match, nothing near      | 50 ms   | 62 ms           | 159 ms  | 97,000    |
| No match, a near word found | 92 ms   | 113 ms          | 258 ms  | 169,000   |

The Worker's own CPU time followed the same pattern: about 1.6 times as much for the last as for a common word. Even the lightest took
well over 10 ms in the profiler, which slows things down, so a board this size may not fit the free plan with or without near matches.
Ranking alone added about 10 ms and 7,000 rows to a word search.

Each person gets 60 searches a minute on the board, and each address when signed out; the count is per Worker isolate.

## Not here

Pivotal keywords this doesn't have, which are searched as text: dates (`created:`, `updated:`, `accepted:` and their variants),
`estimate:`, `is:following`, `is:blocking`, reviews, attachments, integrations, `*` or `?` inside a word, and regular expressions.
