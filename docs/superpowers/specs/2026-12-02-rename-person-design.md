# Rename a person Avanzel knows by voice

Date: 2026-12-02. Branch `rename-person`. Status: built 2026-12-07 (engine, app, e2e); not yet tried on a real library with a real agent.

## Why

Since 0.12.0 the owner names the other side of a call once, and later calls know them. The name is
typed once, quickly, from a question in Library, so it is sometimes wrong: misheard or mistyped
("Marc" for "Mark"), or shorter than the owner wants later ("Mark" → "Mark Johnson"). Today there is
no way to change it. The owner wants to rename the person and have everything that used the old
name follow, "otherwise we lose information": the voice, the call transcripts, the person's page and
every link to it.

A rename is always **the same person with a better name**: a fixed spelling or a fuller name (owner,
2026-12-02). It is never "that was someone else"; no facts move between people.

## Goals

- Settings lists the people Avanzel knows by voice, each with **Rename…**.
- No two people Avanzel knows by voice share a name: a name another voice has joins them only when
  their voices sound alike or the owner says they are the same person; otherwise the owner gives a
  surname or something unique.
- One person's samples from different languages and microphones stay once they share a name.
- Renaming changes, in the open library:
  1. the voice's name in `voices.json` (later calls use the new name);
  2. every call transcript that names them: its `speaker:` field and each `[mm:ss] Old: ` line;
  3. their person page: title, `# heading`, and the old name kept in `aliases:`;
  4. the page's file name, to the new name's slug, and every wikilink to it across the library,
     `index.md` included, so no link points at nothing;
  5. then a short note for the agent to fix the old name where the pages still write it in running
     text ("Marc said the budget is ready").
- Steps 2–4 are done by Avanzel itself, at once and exactly, as one library change (one git
  commit); step 5 is filed like any capture, as the file mode says.

## Non-goals

- Correcting the wrong person (moving facts from one person to another).
- Renaming people who aren't known by voice, or renaming from a library page. (Possible later with
  the same engine operation.)
- Other libraries than the open one: a call filed in another library keeps the old name there.
- Changing the personal dictionary or how dictation spells names.
- An Undo button. Renaming back is the way back; the rename is its own git commit as well.

## Anti-goals

- A broken link anywhere after a rename.
- Touching anything but the person: another page that happens to have the old name as its title in
  another shelf, a capture that isn't a call, the owner's own words in raw/ dictations.
- Two people of one name. Today Save name joins a voice to any voice of the same name without asking,
  so two different Marks become one voice and share one page. From now on two people Avanzel knows
  by voice never share a name: see "Same name" below.
- Losing one language's voice. One person speaking Russian on one call and English on another may
  sound far enough apart to be asked about twice; once both carry one name, both samples must stay.

## Approaches

- **A. Avanzel rewrites everything itself.** Instant, exact, free, but leaves the old spelling in
  running text, which matters most for a misheard name.
- **B. A note for the agent does it all**, as naming a past call does now. Catches every mention,
  but slow, costs a run, and file renames with link rewrites across the library are where agents
  slip.
- **C. Both (chosen by the owner, 2026-12-02).** Avanzel does the mechanical part (transcripts,
  title, alias, file name, links, index); the agent only fixes the spelling left in text.

## How it works

### Settings → General → Calls

Under the Voices row, one row per named voice, sorted by name: the name, "Last heard 1 December" (or
"Last heard today"), and a small secondary **Rename…** button. Pressing it turns that row into a
`TextField` (label "Their name", filled with the current name, selected) with Cancel and **Rename**
(primary, disabled while empty or unchanged). Esc is Cancel. Only one row is in rename at a time.
Built from `Group`, `GroupRow`, `TextField`, `Actions` and `Button`; no new component is expected.

After a rename the row shows the new name, and the Voices row's line says, until the window
closes: "Renamed Marc to Mark. Your agent fixes the name in your notes." (with the file mode's
"tonight" wording when notes wait for the evening review).

`SettingsSnapshot.voices` gains `people: { id, name, lastHeard }[]`; the settings bridge gains
`renameVoice(id, name)`, which returns the next snapshot.

### Main process (`controller.ts`)

`renameVoice(id, name)`:

1. `voiceName(name)` cleans it; nothing for an empty name, an unknown or unnamed voice, or the same
   name exactly.
2. When another voice already has that name, the "Same name" check below runs first: a rename that
   has to ask returns `{ asked: "same-name", name }` and changes nothing yet.
3. `CallVoices.rename(id, name, { join })` renames the voice (joining it to the voice of that name
   when the check allows) and returns the old name.
4. If a library is open: `librarian.renamePerson(old, new)` under the vault lock (see below).
5. If it left a note: `afterCapture(note.path, "Marc is now called Mark.", null)`, as `nameVoice`
   does for a call-speaker note.
6. `pagesVersion += 1`, refresh panel and settings.

### Same name: one person, or two? (owner, 2026-12-07)

Runs whenever a voice gets a name another voice already has (compared case-insensitively, after
NFC): Rename in Settings, and Save name in Library alike.

- **The voices sound alike** (their closest pair of samples at `VOICE_MAYBE`, cosine 0.45, or
  closer): they are one person on another day, microphone or language. They join without a
  question, under the name as typed now.
- **They sound further apart:** the row (Settings) or the question (Library) asks, in place of its
  field: "You already know someone called Mark, whose voice sounds different. Is this the same person?" with
  **Someone else** and **Same person** (primary).
  - **Same person:** they join, and every sample of both is kept (see "Keeping samples"). The voice
    of one person in two languages may score low, so the owner's word wins over the score.
  - **Someone else:** the field comes back with the name kept and selected, and the line "Two
    people can't share a name. Add their surname, or something only they are called, such as Mark
    from Berlin." Save stays disabled while the name is still one a known person has. Nothing is
    saved until the name is unique.
- The voice's score only decides whether Avanzel asks, never what is done: there is no join without
  "Same person" below 0.45, and no refusal of a join the owner confirms.

### Keeping samples

A voice keeps at most `MAX_VECTORS` (5) samples and is matched by the closest one. Today the oldest
goes first, so five English calls would push out the only Russian sample. Instead, when a sixth
comes, the sample most like another one goes (the one of the closest pair that is older), so
different languages, microphones and rooms stay. A join keeps the five most different samples of
both voices the same way.

### Engine: `renamePerson(from, to, now)`

A new module `core/rename-person.ts` with the pure parts, and a librarian method that runs them as
one library change under the lock and commits it (`avanzel: rename person Marc → Mark`, when git
and auto-commit are on). It returns `{ commit, transcripts, page, links, note }`.

1. **Transcripts.** Every capture in `inbox/` and `raw/` whose front matter has `source: call` and
   `speaker:` equal to `from` (compared case-insensitively, after Unicode NFC): its `speaker:` field
   and each body line `^\[\d+:\d\d\] from: ` become `to`. The same for a `call-speaker` note still in
   the inbox whose `speaker:` is `from`: its field and its text ("… was Marc.") say `to`, so a note
   filed after the rename doesn't bring the old name back. Written whole, through a file beside it,
   as `nameCallSpeaker` does.
2. **The person page.** Among the library's pages (every visible `.md` outside `inbox/`, `raw/`,
   `reviews/`, `tasks/`, hidden folders and the folders the owner left out, `excludedFolders`),
   those whose `title:`, one of whose `aliases:`, or (for a note with no `title:`, as Obsidian vaults
   keep them) whose file name is `from`, compared case-insensitively after NFC. If there are several,
   those with `shelf: people` (or under `people/`) win. Exactly one left: it is the person's page.
   None or several: no page or link is changed, and the note to the agent says so.
3. **The page itself.**
   - Found by its title or file name: `title:` (when it has one) becomes `to`; a first `# from`
     heading becomes `# to`; `from` is added to `aliases:` (unless there, in any case) and `to`
     removed from it; `updated:` is today (when it has one).
   - Found by an alias only (the page is "Mark Johnson", alias "Mark"): the title and file stay;
     `to` is added to `aliases:` beside `from`. Steps 4 and 5 are skipped. A rename never loses the
     fuller name a page already has.
4. **The file name.** Renamed only when the old file name was made from the old name, in the
   library's own style:
   - the file name is `from` itself (Obsidian style, "Marc Smith.md", "Серёжа.md"): the new one is
     `to` itself, with what a file name can't hold (`/ \ : * ? " < > |` and the wikilink marks
     `[ ] # ^`) left out;
   - the file name is the slug of `from` (Avanzel style, `marc.md`): the new one is the slug of
     `to`. Both slugs transliterate Cyrillic first (a small Russian table, as AGENTS.md asks agents
     to do; today `slugify` drops non-Latin letters).
   - any other file name stays.

   When a file of the new name exists anywhere in the library (case-insensitively; Obsidian resolves
   `[[name]]` by file name), the new name takes the first free number (owner, 2026-12-07):
   `mark-2.md`, `mark-3.md`; in Obsidian style `Mark Smith 2.md`.

   The file keeps its name, and only its title changes, when the new name is empty or the same as
   the old, when a file of the old name exists elsewhere in the library (`people/marc.md` and
   `topics/marc.md`: `[[marc]]` can't be told apart, so no link could safely be rewritten), or when a
   note in an excluded folder links to the page (it can't be rewritten, so its link would break). A
   number helps in neither case.
5. **Links.** When the file was renamed: in every visible `.md` outside `inbox/`, `raw/` and the
   excluded folders (`index.md` included), every wikilink and embed to the old file name becomes the
   new one: `[[marc]]`, `[[marc|…]]`, `[[marc#…]]`, `[[people/marc]]`, `![[marc]]`, matched
   case-insensitively on the name. A link's shown text that is the old name (`[[marc|Marc]]`)
   becomes the new name. Nothing else in the text changes. On a learned shelf, the owner's own notes
   are rewritten too (only their links, and the person's note its title): the owner asked for the
   rename, which is not a run's edit that `old-notes.ts` guards against. When the renamed page is on
   `.avanzel/learned-notes.json`'s list of pages Avanzel made, the list gets its new path.
6. **The note.** A capture, `source: person-renamed`, context `{ from, to, page }` (page: the
   library path after the rename, or none), text "Marc is now called Mark." Its prompt note
   (`prompts.ts`, beside `speakerNote`) tells the agent: Avanzel has already changed the person
   page's title, file name and links and the transcripts. Where pages still write the old name for
   this person in text, write the new one. Keep the old name in the page's aliases. Don't rename or
   move files, don't change `raw/` or `inbox/`, and don't make a new person page. When no page or
   several were found, it says so and asks the agent to rename the person's page title (only) if it
   finds one. A name in the note is quoted and cleaned as `speakerNote` cleans it.
7. `log.md` gets one line: `rename person | Marc → Mark`.

A rename that finds nothing to change in the library (no transcript, no page) still renames the
voice, and still leaves the note: the agent may find the name in text.

## Edge cases settled

- New name equal to another known voice's name, and the owner said (or the voices showed) it is the
  same person: the voices join, under the name as typed now (today `nameVoice` keeps the existing
  voice's spelling; a join takes the new one). The library steps run as for any rename. If that
  person has a page of the new name already, the old page gets the next number (`mark-2.md`) and
  the new title, and the note tells the agent both pages are one person: bring what the numbered
  page says onto the other, citing as usual, and leave the numbered page with a line that links to
  it. Avanzel merges no pages itself.
- The note's filing: as for a call-speaker note, `afterCapture` files it as the file mode says. In
  evening mode that shows the capsule's "saved" card; a rename from Settings must not, so the note
  is kept for the review without a card (a quiet option on `afterCapture`, or the note written
  without it).
- The prompt: the librarian reads a `person-renamed` capture as it reads a call-speaker one
  (`#speakerOf`, `librarian.ts:1102`), and `filePrompt` gets an option for it (beside `speaker`).
- Undo of a filing from before the rename: it may now conflict with the rename's commit and fail, as
  Undo does after any later change to the same pages. Accepted.
- Case-only change ("mark" → "Mark"): allowed; the slug is the same, so no file rename and no link
  change.
- A page link written with the title instead of the file name (`[[Marc]]` when the file is
  `marc.md`): matched case-insensitively, so it is rewritten.
- A call in the inbox, not filed yet: its transcript is renamed in place and later filed with the
  new name.
- A filing running meanwhile: the lock makes the rename wait for it.

## Left to the builder

- The exact wording of the Settings row and the line after a rename, checked by the
  `design-reviewer` subagent.
- How the librarian method shares code with `#shelfOperation` (commit and lock), and whether the
  pure parts are tested as plain functions.
- Tests: engine unit tests for each step; app tests for `CallVoices.rename`; one e2e that renames a
  voice with a person page, a meeting page linking it, an inbox and a raw transcript, and checks the
  files and the note; one e2e per same-name answer (alike: joined silently; Same person; Someone
  else, then a surname), in Library and in Settings; an engine test that a sixth sample pushes out the
  most alike one, not the only one of another language.
- Docs: `docs/user/voice.md` and `docs/user/mac-app.md`.

## As built (2026-12-07)

- The same-name question reads "You already know someone called Mark, whose voice sounds different. Is this the same person?"
  ("a Anna" read wrong). In Settings it is a `Notice` under the row, as in Library; the focus goes to Same person, and Esc is
  Someone else.
- After a rename the person's row says what became of the notes (`VoiceRenamed.notes`): renamed (the agent fixes the text, now or
  tonight), none (no library open: only the voice changed), or failed (the notes still say the old name). A join says
  "Marc and Mark are one person now."
- In evening mode the agent's note waits for the review with no capsule card; otherwise it is filed at once, as a call-speaker note is.
- Code review (2026-12-07): every new text is worked out first, then written all or none: a write that fails puts back the ones
  before it and the file name, and the app gives the voice its old name back (unless it joined another) and says nothing changed.
  Only a page on a people folder (`people/`, `shelf: people`, or a learned folder such as People, Contacts, Люди) is taken for the
  person's: a note on Paris the city is never renamed for a person called Paris. Notes that are links to files elsewhere are left
  as they are, and a link from one keeps the page's file name. Links in code stay; links in tables (`[[marc\|Marc]]`) follow.
  Aliases are read as Obsidian writes them (unindented or quoted block items, one bare value); CRLF and a byte-order mark are kept.
