# Page checks after filing

Date: 2026-12-11. Branch `graph-links`. Issues AVAN-34 (Graph 1) and AVAN-37 (Graph 4), under AVAN-33.
Status: design; the owner handed the ordering and the how to the agent on 2026-12-11 ("manage the task
order yourself"), so the calls below are the agent's, stated here to be checked.

## Why

A client measured a library of about 150 pages after a month of daily use: 69 wikilinks to pages that
don't exist (half of them mechanical: wrong case, a shelf folder in the link, a title instead of the file
name), 31 pages with neither `created` nor `updated`, 7 pages named after a capture id, one page with 36
tags. Nothing in the engine checks what the agent wrote: the agent chooses names, dates, links and tags on
its own, and the guard only puts back what it must not have touched. The client fixed the library with a
script; the app should do that itself, right after each filing, while the run's changes are known.

The evening review quotes the agent's closing message ("Done. I created…") as each capture's line. A line
built from what changed reads better and is where the checks report.

## Goals

- After a successful filing run, every shelf page the run created or changed is checked and mechanical
  faults are fixed, before the run is logged, archived and committed, so the fix is part of the filing's
  commit and Undo covers it.
- Dates: every checked page has `created` and `updated`.
- Links: a wikilink to nothing is pointed at the page it meant when that is unambiguous; the rest are
  reported.
- Names: a new page named after a capture id, or sharing a file name with a page on another shelf, is
  renamed after its title, and this run's links to it follow.
- Tags: a page keeps at most four tags.
- The review says what changed per capture, and what the checks did.

## Non-goals and anti-goals

- No pass over the whole library (that is the client's script; a later "tidy the library" could reuse these
  functions). Only this run's pages.
- Never change a page's prose or a Log bullet's words: front matter and wikilink targets only.
- Never touch captures (`inbox/`, `raw/`), `reviews/`, `tasks/`, or the owner's own notes on learned
  shelves (the pages `ownersNotes` names): those may only be added to, and their front matter is theirs.
- No new tags, no tag vocabulary (Graph 2), no backlinks (Graph 3), no project pages.
- A check that fails (a page that can't be read or written inside the library) leaves that page as it is
  and reports nothing: a check must never fail a filing that succeeded.

## Approaches considered

1. **Prompt only**: tell the agent harder. Rejected: the client's library ran on these rules already.
2. **A deny hook at write time** (the guard model). Rejected: a hook sees one write at a time and can't
   resolve links against pages the same run is still writing; refusing a write makes the agent flail.
3. **A fix-up after the run, before commit** (chosen). The run's `changes` are known, the library is
   quiet, every rewrite is a plain file edit inside the library with the same path safety as the guard's
   restorals, and the review can say what was done.

## The checks

Run in `#fileOne` after `restoreKept` and `restoreCapture` and before the log line, `#rememberAvanzelPages`,
the archive and the commit; only when the run is not an error (`#notFiled` is null). Input: the pages of
`changes` (created and modified Markdown files in a top-level folder), minus `SPECIAL_DIRS`, minus the
owner's notes on learned shelves, minus pages that aren't plain files reachable without a symlink. The
excluded folders in settings are already kept out by `restoreKept`.

Order per run: names first (so links are checked against final names), then links, then tags and dates
(one write per page). All edits go through one journal; a thrown error rolls the journal back and the
filing goes on unchecked.

### Names (created pages only)

- Capture-id name: the file stem starts with a capture stamp, `YYYY-MM-DD-HHMMSS`. (`meetings/2026-12-01-
  budget.md` has a date, not a stamp, and stays. The test agent's `idea-<capture-id>` has the stamp inside,
  not first, and stays.)
- Duplicate stem: the stem equals, case- and NFC-insensitively, the stem of a Markdown file in another
  top-level folder that is a shelf page (not `SPECIAL_DIRS`), or of another page created earlier in this
  run's list.
- The new stem: `slugify(transliterate(title), 8, 60)` from the page's `title`, else from its first `#`
  heading; with no title or heading, the page is left as it is and reported. Then `freeStem(slug, taken,
  false)` against every Markdown stem in the library: `slug-2`, `slug-3`.
- The rename moves the file in its folder and rewrites links to the old stem in: this run's pages,
  `index.md`, and the part of `log.md` written during this run (after `logBefore`); `withLinksRenamed` does
  the text. Old lines of `log.md` are never rewritten.

### Links (every checked page)

A wikilink or embed outside code, `[[target]]`, `[[folder/target#heading|shown]]`, `![[file.png]]`,
resolves when a visible file's name matches: for a target without an extension, a Markdown file's stem;
with one, the file's name. A folder in the target must match the file's folder when the folder exists in
the library; a target whose folder does not exist is looked up by its name alone. Matching is NFC and
case-insensitive. A link that resolves is left exactly as written.

For a target that resolves to nothing, in this order, each requiring exactly one candidate:

1. its name as a stem, any case (`[[Mark-Smith]]` → `[[mark-smith]]`; `[[persons/mark-smith]]` →
   `[[mark-smith]]` when there is no `persons/` folder);
2. its name as a page's `title`;
3. its name as one of a page's `aliases`;
4. its name's slug (`slugify(transliterate(name), 8, 60)`) as a stem.

The fixed link keeps its `!`, heading and shown text. When it had no shown text and the new stem differs
from the written name in more than case, the written name becomes the shown text (`[[Mark Smith]]` →
`[[mark-smith|Mark Smith]]`) so the page reads as before. Two or more candidates, or none: the link is
left as written and reported as unresolved for that page.

Links to captures (`[[2026-10-20-140312-…]]`) resolve against `inbox/` and `raw/` like any file. Links
inside fenced blocks and inline code are left alone (`outsideCode`).

### Tags

`MAX_PAGE_TAGS = 4`. A page with more keeps, in their written order, first the tags that other shelf pages
carry (`tagCounts` without this page), then the rest, until four; the dropped tags are reported. The
`tags:` line is rewritten as a flow list with `yamlScalar`; a block-list `tags:` is rewritten as a flow
list too. Nothing is added.

### Dates

- `updated`: set to today (local date) on every checked page.
- `created`: kept when present. When missing: the earliest date of a `## Log` bullet, else today.
- A page with no front matter gets one with exactly these two fields.
- Fields are added at the end of the front-matter block; present ones are replaced in place.

### What the review says (Graph 4, same change)

`digest()`'s What went where: one line per filed capture built from the changes:
`- [[capture]]: new [[a]]; updated [[b]], [[c]].` With no page changed: `- [[capture]]: no page changed.
The agent said: …` (the message, collapsed, cut to 300). The New/Updated sub-lines go. Then, as
sub-lines, what the checks did, only when they did something:

- `  - Renamed [[old]] to [[new]]: pages are named after their title.` or `…: a page on <shelf> had that
  name.`
- `  - Fixed N links on [[page]].`
- `  - [[page]] keeps four tags; dropped: a, b.`
- `  - [[page]] has no title to be named after.`

Needs attention gains, after the failed captures: `- [[page]]: links to nothing: [[x]], [[y]]` for each
page with unresolved links. The restored-words and guarded lines stay as they are.

`FileOutcome` gains `checks: PageChecks` (renamed, linksFixed per page, unresolved per page, tagsDropped
per page, unnamed pages), empty on failure. The app's `message` uses are unchanged.

## What's left to the builder

- Module `packages/engine/src/core/page-checks.ts`: pure functions (`fixLinks(text, index)`,
  `trimTags`, `withDates`, `newNameFor`) and `checkPages(root, pages, options)` that reads, decides,
  writes through a journal and returns `PageChecks`. Export `outsideCode`, `WIKILINK`, `linksTo`,
  `withLinksRenamed` from rename-person or move them to a shared `links.ts`.
- Tests: `test/core/page-checks.test.ts` for each rule and edge (CRLF and BOM kept, code spans skipped,
  a block-list tags field, ambiguous title, owner's note untouched, symlinked page skipped); a librarian
  test that the fake agent's page gets dates and the review's new lines; `librarian-runs` digest test
  updated.
- The page index for links and titles is built once per run from the library's visible Markdown files;
  front matter is read only when a link needs resolving.
