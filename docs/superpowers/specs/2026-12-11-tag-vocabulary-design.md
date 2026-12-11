# A tag vocabulary the library owns

Date: 2026-12-11. Branch `graph-links`. Issue AVAN-35 (Graph 2), under AVAN-33. Status: design, the agent's
calls (the owner asked for the whole feature to be built, then reviewed).

## Why

The client's library grew 92 tags in a month, 58 of them on one or two pages: every agent note invented
tags (PR numbers, dates, people's names, page names). The only control was the prompt rule "reuse existing
tags". A list the library owns, which the librarian and `remember` choose from, and a hold on tags that are
not on it, keeps the vocabulary small without the owner policing every page.

## Goals

- The list lives in the library, in a file the owner can read and edit in any editor: `tags.md`.
- The filing prompt, the agents' MCP instructions and `library_overview` show the list; a tag not on it is
  held: it is taken off the page and recorded as a proposal with the pages that carried it.
- A proposal becomes a tag when the owner accepts it in Settings, or when three pages have carried it. Then
  the tag goes back on those pages.
- Dropping a proposal declines the tag: it is taken off pages from then on without being proposed again.
- Nested tags are the way to group: `project/<name>`, `area/<name>`. A group is allowed by its first part:
  with `project` on the list, `project/avanzel` is allowed.
- A library with no `tags.md` behaves as before. The owner starts a list from Settings, or Learn this
  library writes one when it is applied.

## Non-goals

- No tag is ever added by the app to a page the agent did not tag, except a promoted proposal going back on
  the pages that proposed it.
- No synonym detection; "a tag that means the same" stays the agent's job, told in the prompt.
- No per-shelf vocabularies.

## Approaches considered

1. **Vocabulary in config.toml.** Rejected: the owner should see and edit tags where their notes are, and
   Obsidian shows a Markdown file, not the app's settings.
2. **Refuse tags at write time (guard hook).** Rejected: the guard sees one write; it cannot hold and count,
   and a refusal makes the agent flail.
3. **A `tags.md` the page checks enforce after the run** (chosen): one enforcement point, the one Graph 1
   built; `remember` and the prompt only steer.

## The file

```markdown
# Tags

The tags the librarian and your other agents choose from. One per line; a dash and a few words say what
it means. Avanzel keeps the two sections below.

- health — body, sleep, sport
- project — a project, as project/<name>
- work

## Proposed

Tags an agent used that aren't on the list. Avanzel holds them until you accept them in Settings, or
three pages carry them.

- running (2): [[run-a-marathon]], [[knee-pain]]

## Declined

- pr-12
```

Only the list items count; the prose is kept as written. Items before the first `##` are the list;
`## Proposed` and `## Declined` are the app's. A tag's meaning follows ` — ` or `: `. The file is read and
written in the library root; it is never a shelf page (no folder), so no check touches it.

## Where it acts

- **Page checks** (`checkPages`): with a vocabulary, before the cap: a tag that is allowed stays; a declined
  tag is dropped; any other tag is held: taken off the page, added to the proposal with this page. A
  proposal that reaches three pages is promoted: it joins the list, and goes back on each page that
  proposed it when that page has room under the cap. The checks report `tagsHeld` (page, tags) and
  `tagsPromoted` (tag, pages); the review says both.
- **The filing prompt**: a note listing the vocabulary, that a group takes a name after the slash, and that
  a tag off the list is held, so to prefer one that is on it.
- **AGENTS.md template**, rule 11: choose from `tags.md` when the library has one.
- **MCP**: `library_overview` returns `vocabulary` (the list, null without a file); `remember` returns
  `held_tags` (the given tags that are off the list) beside `new_tags`; the instructions and the tool's
  rules say to take tags from the vocabulary.
- **Settings → General, Tags group**: with no list, one row that says agents invent tags without one, and
  Start a list (the tags two or more pages carry; all of them when none repeats). With a list: a row with
  how many tags `tags.md` holds, and a row per proposal with the pages, Accept and Drop. Each action is one
  commit through the librarian, like a shelf change.
- **Learn this library**: applying a study writes `tags.md` as Start a list does, when there is none.

## What's left to the builder

- `packages/engine/src/core/vocabulary.ts`: parse, render, `allows`, `holdTags`, `startingVocabulary`;
  `Librarian.changeVocabulary(op)` as one commit; tests for the round trip, a group, promotion at three,
  decline, and a page at the cap.
- `apps/mac`: `LibraryInfo.tagList`, `settings.tagList(op)`, the Tags group in General, an e2e in
  `tags.spec.ts` (Accept writes the file and tags the page; Drop declines; Start a list).
