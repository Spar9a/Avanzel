# Rename a person Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Rename a person Avanzel knows by voice from Settings, with the voice, call transcripts, person page, file name and links following at once, and a note that has the agent fix the old name left in text; never let two people share a name.

**Architecture:** Engine: voice-index rules (`core/voices.ts`) and a new `core/rename-person.ts` of pure text/file-name functions, run by a `Librarian.renamePerson` library change (lock, owner changes committed, one commit). App: `CallVoices` gains rename/join and lists people; the controller wires Settings and Library to it; the renderer adds the people rows and the same-name question.

**Tech Stack:** TypeScript, Node fs, Vitest, Electron, React with `@avanzel/ui`, Playwright e2e.

**Spec:** `docs/superpowers/specs/2026-12-02-rename-person-design.md`

## Global Constraints

- Voices never go into the library; `voices.json` stays 0600, written atomically (as today).
- `VOICE_MAYBE` (0.45) decides "sound alike"; `MAX_VECTORS` stays 5.
- Names compared case-insensitively after NFC.
- Renderer: only `@avanzel/ui` components, window CSS arranges only; copy in sentence case, no "!", people are they/them. Interface files are edited with Edit/Write only (hook).
- Copy fixed by the spec: "You already know a Mark whose voice sounds different. Is this the same person?", buttons **Someone else** / **Same person**; "Two people can't share a name. Add their surname, or something only they are called, such as Mark from Berlin."; note text "Marc is now called Mark."; log line `rename person | Marc → Mark`; commit `avanzel: rename person Marc → Mark`.
- Run tests from the worktree root: `npm test -w @avanzel/engine`, `npm test -w apps/mac` (or the package's own name), `npm run design:check -- --changed`.

## Review Focus

1. A link with a heading or a shown text (`[[marc#Log|Marc]]`) and an embed: rewritten, nothing else in the line. (Task 2 test.)
2. The old name inside other words ("Marcus", "[00:03] Marcus: …"): never touched. (Task 2 test.)
3. A `people/marc.md` and a `topics/marc.md`: file not renamed, no link changed. (Task 2 test.)
4. The new name taken by a file: numbered `mark-2.md`, links point at it. (Task 2 test.)
5. Same name, voices far apart, Save name without the owner's "Same person": nothing joins. (Task 1 and Task 3 tests.)

---

### Task 1: Voice index: joining, keeping samples, sounding alike

**Files:**
- Modify: `packages/engine/src/core/voices.ts` (`withVector`, `nameVoice`, parse trimming), `packages/engine/src/index.ts` exports
- Test: `packages/engine/test/core/voices.test.ts`

**Interfaces:**
- Produces:
  - `voicesAlike(a: Voice, b: Voice): number` — the closest pair's cosine.
  - `keptVectors(vectors: readonly number[][]): number[][]` — at most MAX_VECTORS: while over, drop the older of the closest pair.
  - `nameVoice(index, id, name, { join = false } = {}): VoiceIndex` — when another voice has the name (case-insensitive, NFC): joins when `join` or `voicesAlike >= VOICE_MAYBE`, under the name as typed, vectors `keptVectors([...other, ...this])`, `lastHeard` the later; otherwise returns `index` unchanged. Works for named and unnamed voices (a rename is a `nameVoice` on a named voice).
  - `namedLike(index, id): string[]` — names of the other named voices that sound alike (`>= VOICE_MAYBE`) to voice `id`.
  - `nameTaken(index, id, name): boolean` — another voice has that name.

- [ ] Step 1: tests: `keptVectors` drops the more alike older sample, keeps a lone far one (six vectors: five near `[1,0,0]` variants, one `[0,1,0]` first → `[0,1,0]` stays); `withVector` path through `hearVoice` keeps the far one too; `nameVoice` same name + far voices + no join → unchanged; + `join` → one voice named as typed ("mark" kept → typed "Mark" wins); same name + alike voices → joins without `join`; rename of a named voice to a new name → renamed, id kept; `namedLike` lists only alike named voices.
- [ ] Step 2: run `npm test -w @avanzel/engine -- voices` → FAIL.
- [ ] Step 3: implement; `withVector` uses `keptVectors`.
- [ ] Step 4: run → PASS; commit `engine: two people never share a name …`.

### Task 2: Engine: renamePerson

**Files:**
- Create: `packages/engine/src/core/rename-person.ts`
- Modify: `librarian.ts` (method `renamePerson`, `#renamedOf` reader, prompt option), `prompts.ts` (`renameNote`, `FilePromptOptions.renamed`), `index.ts` exports
- Test: `packages/engine/test/core/rename-person.test.ts`, `prompts.test.ts`, `librarian-file.test.ts`

**Interfaces:**
- Produces (rename-person.ts):
  - `PERSON_RENAMED_SOURCE = "person-renamed"`
  - `personSlug(name: string): string` — Russian transliteration then `slugify(name, 8, 60)`.
  - `withCallRenamed(text: string, from: string, to: string): string | null` — a `source: call` capture with `speaker: from`, or a `source: call-speaker` note with `speaker: from` (also its "was From." text): renamed; null otherwise.
  - `withPageRenamed(text: string, from: string, to: string, today: string, how: "title" | "alias"): string`
  - `withLinksRenamed(text: string, oldStem: string, newStem: string, from: string, to: string): string`
  - `newStemFor(oldStem: string, from: string, to: string): string | null` — `to` cleaned (Obsidian style) when `oldStem` ≈ `from`, `personSlug(to)` when `oldStem === personSlug(from)`, else null.
  - `freeStem(stem: string, taken: (stem: string) => boolean, obsidian: boolean): string` — `stem`, `stem-2`… or `Stem 2`….
- Produces (librarian): `renamePerson(from: string, to: string, now?: Date): Promise<PersonRenamed>` with `PersonRenamed = { commit: string | null; transcripts: string[]; page: string | null; links: string[]; note: Capture }`.
- Prompt: `FilePromptOptions.renamed?: { from: string; to: string; page: string | null } | null`; the note says what Avanzel did and what is left to the agent (spec step 6).

- [ ] Step 1: unit tests for each pure function: links (`[[marc]]`, `[[marc|Marc]]`→`[[mark|Mark]]`, `[[marc#Log]]`, `[[people/marc]]`, `![[marc]]`, `[[Marc]]` case, `[[marcus]]` untouched); call text (`[00:03] Marc: ` renamed, `Marcus:` not; `speaker:` field; call-speaker note body); page by title (title, `# heading`, aliases add/remove, updated) and by alias (title kept, alias added); `newStemFor` (Obsidian, slug, Cyrillic "Серёжа"→"Сергей" both styles, unrelated → null); `freeStem`.
- [ ] Step 2: librarian tests in a temp library: person page + meeting linking + index line + raw transcript + inbox transcript → all renamed, one commit, log line, note capture with `source: person-renamed`; two `marc.md` → no file rename, no link change; new stem taken → `mark-2.md`; alias-found page keeps title; an excluded folder linking → no file rename; learned-notes `avanzel` list path updated; no page → transcripts only, note still made. Prompt test: a `person-renamed` capture gets the note.
- [ ] Step 3: run → FAIL; implement; run → PASS; commit `engine: renamePerson …`.

### Task 3: App main: rename, join, people list

**Files:**
- Modify: `apps/mac/src/main/call-voices.ts`, `controller.ts`, `ipc.ts`, `apps/mac/src/preload/index.ts`, `apps/mac/src/shared/ipc.ts`
- Test: `apps/mac/test/call-voices.test.ts`

**Interfaces:**
- `CallVoices.name(id, name, { join = false } = {}): VoiceCall[] | null` — null also when the name is taken and they may not join (windows told).
- `CallVoices.rename(id, name, { join }): string | null` — the old name, or null when nothing changed.
- `CallVoices.people(): VoicePerson[]`; `VoicePerson = { id: string; name: string; lastHeard: string; alike: string[] }`, sorted by name.
- `VoiceAsk.alike: string[]`; `PanelSnapshot.voiceNames: string[]`; `SettingsSnapshot.voices.people: VoicePerson[]`.
- Panel action `voice-join:<id>\n<name>` (Same person) beside `voice-name:`.
- Settings bridge `renameVoice(id: string, name: string, join: boolean): Promise<SettingsSnapshot>`, channel `settings:rename-voice`.
- Controller `renameVoice` per spec "Main process"; `afterCapture(..., { quiet: true })`-style option so evening mode shows no card for this note.

- [ ] Step 1: tests: `name` refuses a taken far name without join, joins with it; `rename` returns old name; `people` sorted with `alike`; `asks` carry `alike`.
- [ ] Step 2: FAIL → implement → PASS; typecheck `npm run typecheck -w apps/mac` (or the package's script); commit.

### Task 4: Renderer: people rows and the same-name question

**Files:**
- Modify: `apps/mac/src/shared/voices.ts` (copy + `sameNameCheck(name, ownName, names, alike): "free" | "join" | "ask"`), `apps/mac/src/renderer/panel/main.tsx` (VoiceQuestion), `apps/mac/src/renderer/panel/copy.ts`, `apps/mac/src/renderer/settings/panes/General.tsx` (PeopleRows), `apps/mac/src/renderer/settings/copy.ts`
- Test: `apps/mac/test/voices-copy.test.ts`

- [ ] Step 1: tests for `sameNameCheck` and copy (`sameNameQuestion("Mark")`, `lastHeardLine`).
- [ ] Step 2: implement; VoiceQuestion: "ask" → question with Someone else / Same person; Someone else → field with hint, Save disabled while taken. Settings: a row per person, Rename… → field + Cancel/Rename, same flow; line after a rename.
- [ ] Step 3: `npm run design:check -- --changed`; design-reviewer subagent; commit.

### Task 5: e2e and docs

**Files:**
- Modify: `apps/mac/e2e/voices.spec.ts`, `docs/user/voice.md`, `docs/user/mac-app.md`

- [ ] Step 1: e2e (d) Settings rename with library files → files renamed, note left; (e) Library Save name of a known far name → question; Same person → joined; (f) Someone else → hint, Save disabled until unique.
- [ ] Step 2: run `npx playwright test e2e/voices.spec.ts` (ELECTRON_RUN_AS_NODE unset) → PASS; docs; commit.
