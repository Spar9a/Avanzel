// Settings → General: the library, where it is and what it holds, with its shelves under it, and the shelves of your own (panes/Shelves.tsx); when a thought is
// filed; Avanzel's version and its updates; and opening at login. Without a library, the Notice that says why stands where
// the library would be, and the other groups follow as usual. Each control applies at once. The shortcuts have a pane of their own.
import { Actions, Button, Confirm, Group, GroupRow, Notice, Progress, Row, Segmented, ShelfDrawer, Stack, Switch, Text, TextField, type SegmentedOption } from "@avanzel/ui";
import { Fragment, useRef, useState, type ReactNode } from "react";
import type { FileMode, UpdateStatus, VoicePerson } from "../../../shared/ipc.ts";
import { nameTakenLine, SAME_PERSON, sameNameCheck, sameNameQuestion, SOMEONE_ELSE } from "../../../shared/voices.ts";
import { fileModeLine, FORGET_VOICES, FORGET_VOICES_QUESTION, FORGET_VOICES_VERB, lastHeardLine, libraryLine, PERSON_NAME_FIELD, RENAME_CANCEL, RENAME_PERSON, RENAME_VERB, renamedLine, voicesLine, RESTART_NOT_CALLED_OFF, RESTART_NOT_STARTED, UPDATE_CHECK_NOT_STARTED, UPDATE_NOT_NOW, updateLine, versionLabel } from "../copy.ts";
import { attemptChange, NoLibrary, type PaneProps } from "../parts.tsx";
import type { ReviewEdits } from "./Reviews.tsx";
import { Shelves } from "./Shelves.tsx";
import type { StudyReviewState } from "./StudyReview.tsx";

const api = window.avanzel.settings;

/**
 * Calls' Voices row: what Avanzel does with the voices on calls, who it knows and how many wait for a name, and Forget all voices…, which
 * asks first (it can't be taken back), as every delete does. With no voice kept the button stays where it is, disabled, so that the focus
 * of a Forget just made isn't lost with it.
 */
function VoicesRow(props: PaneProps): ReactNode {
  const [asking, setAsking] = useState(false);
  const { named, unnamed } = props.snap.voices;
  return (
    <GroupRow label="Voices" description={voicesLine(props.snap.voices)}>
      <Confirm
        open={asking}
        question={FORGET_VOICES_QUESTION}
        confirmLabel={FORGET_VOICES_VERB}
        onConfirm={() => {
          setAsking(false);
          void attemptChange(props, () => api.forgetVoices());
        }}
        onCancel={() => setAsking(false)}
      >
        <Button size="small" variant="danger" expanded={asking} disabled={named + unnamed === 0} onClick={() => setAsking(!asking)}>
          {FORGET_VOICES}
        </Button>
      </Confirm>
    </GroupRow>
  );
}

/** What a person's row is doing: showing them, renaming them (the name typed, and the name said to be someone else's), or asking. */
type Renaming = { id: string; name: string; someone: string | null; asking: boolean };

/**
 * The people Avanzel knows by voice, a row each under Voices, sorted by name: when they were last heard, and Rename…, which turns the row
 * into their name in a field with Cancel and Rename (one row at a time; Esc is Cancel). A rename changes the voice and, in the open
 * library, everything that names them; the row then says so. A name someone else has, whose voice this one doesn't sound like, asks
 * first whether they are the same person (`sameNameCheck`): Same person joins them; Someone else brings the field back, saying to add a
 * surname, and Rename waits until no one has the name.
 */
function PeopleRows(props: PaneProps): ReactNode {
  const { people } = props.snap.voices;
  const [renaming, setRenaming] = useState<Renaming | null>(null);
  const [saving, setSaving] = useState(false);
  const [renamed, setRenamed] = useState<{ id: string; from: string; to: string } | null>(null);
  const field = useRef<HTMLInputElement>(null);
  const names = people.map((person) => person.name);
  const evening = props.snap.app.fileMode === "evening";

  const rename = async (person: VoicePerson, name: string, join: boolean) => {
    setSaving(true);
    const next = await props.attempt(() => api.renameVoice(person.id, name, join));
    setSaving(false);
    if (!next) return;
    props.onChange(next);
    setRenaming(null);
    setRenamed({ id: person.id, from: person.name, to: name });
  };

  return (
    <>
      {people.map((person) => {
        const editing = renaming?.id === person.id ? renaming : null;
        if (!editing) {
          const line = renamed?.id === person.id && renamed.to === person.name ? renamedLine(renamed.from, renamed.to, evening) : lastHeardLine(person.lastHeard);
          return (
            <GroupRow key={person.id} label={person.name} description={line} live={renamed?.id === person.id}>
              <Button size="small" variant="secondary" disabled={renaming !== null} onClick={() => setRenaming({ id: person.id, name: person.name, someone: null, asking: false })}>
                {RENAME_PERSON}
              </Button>
            </GroupRow>
          );
        }
        const typed = editing.name.trim();
        const check = sameNameCheck(typed, person.name, names, person.alike);
        const taken = editing.someone !== null && (check === "ask" || check === "join");
        const ready = typed !== "" && check !== "same" && !taken;
        const cancel = () => setRenaming(null);
        const save = () => {
          if (!ready || saving) return;
          if (check === "ask") setRenaming({ ...editing, asking: true });
          else void rename(person, typed, false);
        };
        if (editing.asking) {
          return (
            <Fragment key={person.id}>
              <GroupRow label={person.name} description={sameNameQuestion(typed)} live />
              <div className="settings-editor">
                <Actions>
                  <Button
                    variant="secondary"
                    disabled={saving}
                    onClick={() => {
                      setRenaming({ ...editing, someone: typed, asking: false });
                      requestAnimationFrame(() => field.current?.select());
                    }}
                  >
                    {SOMEONE_ELSE}
                  </Button>
                  <Button variant="primary" busy={saving} onClick={() => void rename(person, typed, true)}>{SAME_PERSON}</Button>
                </Actions>
              </div>
            </Fragment>
          );
        }
        return (
          <Fragment key={person.id}>
            <GroupRow label={person.name}>
              <div className="settings-field">
                <TextField
                  ref={field}
                  label={PERSON_NAME_FIELD}
                  labelHidden
                  value={editing.name}
                  autoFocus
                  description={taken && editing.someone !== null ? nameTakenLine(editing.someone) : undefined}
                  onChange={(name) => setRenaming({ ...editing, name })}
                  onEnter={save}
                  onEscape={cancel}
                />
              </div>
            </GroupRow>
            <div className="settings-editor">
              <Actions>
                <Button variant="quiet" onClick={cancel}>{RENAME_CANCEL}</Button>
                <Button variant="primary" busy={saving} disabled={!ready} onClick={save}>{RENAME_VERB}</Button>
              </Actions>
            </div>
          </Fragment>
        );
      })}
    </>
  );
}

/** When a thought is filed: now, by the agent, or at the evening review. */
const FILE_MODES: readonly SegmentedOption<FileMode>[] = [
  { value: "now", label: "Right away" },
  { value: "evening", label: "Tonight" },
];

/**
 * The Updates row's control, at its right, as the update is: Check now, the download's progress, Restart to update (busy once the restart
 * has begun), Not now while the restart waits for work in progress, or Try again. Restart to update is a secondary: the pane's primary
 * belongs to its Notices, and an update is never urgent.
 */
function UpdateControl({ status, onCheck, onRestart, onNotNow }: { status: UpdateStatus; onCheck(): void; onRestart(): void; onNotNow(): void }): ReactNode {
  switch (status.kind) {
    case "off":
      return null;
    case "idle":
    case "current":
      return <Button size="small" variant="secondary" onClick={onCheck}>Check now</Button>;
    case "checking":
      return <Button size="small" variant="secondary" busy>Check now</Button>;
    case "downloading":
      return (
        <Row gap={8}>
          <div className="settings-meter">
            <Progress label="Downloading the update" value={status.percent / 100} />
          </div>
          <Text variant="footnote" tone="secondary" as="span" numeric>{`${status.percent}%`}</Text>
        </Row>
      );
    case "ready":
      if (status.waitingFor !== null) return <Button size="small" variant="quiet" onClick={onNotNow}>{UPDATE_NOT_NOW}</Button>;
      return (
        <Button size="small" variant="secondary" busy={status.restarting} onClick={onRestart}>
          Restart to update
        </Button>
      );
    case "problem":
      return <Button size="small" variant="secondary" onClick={onCheck}>Try again</Button>;
  }
}

/**
 * Avanzel's version and its update: the row's line says what the update is doing, its button what can be done about it, and the switch
 * lets Avanzel look by itself (on until the person turns it off; Check now works either way). A screen reader hears the line change once
 * the person has asked for something here. A build that doesn't look for updates (a development build, the tests) says so, and has
 * neither the button nor the switch: it promises nothing the build doesn't do.
 */
function UpdatesGroup(props: PaneProps): ReactNode {
  const { snap } = props;
  const { update } = snap;
  const off = update.status.kind === "off";
  const [asked, setAsked] = useState(false);
  const check = () => {
    setAsked(true);
    void attemptChange(props, () => api.checkForUpdates(), UPDATE_CHECK_NOT_STARTED);
  };
  const restart = () => {
    setAsked(true);
    void attemptChange(props, () => api.restartToUpdate(), RESTART_NOT_STARTED);
  };
  const notNow = () => {
    setAsked(true);
    void attemptChange(props, () => api.cancelRestartToUpdate(), RESTART_NOT_CALLED_OFF);
  };
  return (
    <Group label="Updates">
      <GroupRow label={versionLabel(update.version)} description={updateLine(update, snap.app.checkForUpdates, new Date())} live={asked}>
        <UpdateControl status={update.status} onCheck={check} onRestart={restart} onNotNow={notNow} />
      </GroupRow>
      {!off && (
        <Switch
          label="Check for updates automatically"
          checked={snap.app.checkForUpdates}
          onChange={(checkForUpdates) => attemptChange(props, () => api.setApp({ checkForUpdates }))}
        />
      )}
    </Group>
  );
}

/**
 * The General pane. `edits` are the Settings window's (useReviewEdits): turning the evening review on here saves it as
 * the Reviews pane does, and waits as its switch does while a save of it is on its way. A save main refuses is told by the
 * window ("That change wasn't saved."), as any change here is, and only there: the failure `edits` kept of it, which the
 * Reviews pane would tell again under the review, is cleared.
 */
export function General(props: PaneProps & { edits: ReviewEdits; review: StudyReviewState }): ReactNode {
  const { snap, onChange, attempt, edits } = props;
  const lib = snap.library;
  // The evening review, as the Reviews pane tells it from the others: by its kind. Tonight files only while it is on.
  const evening = snap.tasks.find((task) => task.kind === "evening-review") ?? null;
  return (
    <Stack gap={20}>
      {lib?.exists ? (
        <Group label="Library">
          <GroupRow label={lib.label} description={libraryLine(lib.shelves, lib.isGit, lib.autoCommit, lib.gitUsable)}>
            <Row gap={8}>
              <Button size="small" variant="secondary" onClick={() => api.showLibrary()}>Show in Finder</Button>
              {snap.opensInObsidian && (
                <Button size="small" variant="secondary" onClick={() => api.openLibrary()}>Open in Obsidian</Button>
              )}
              <Button size="small" variant="secondary" onClick={() => attemptChange(props, () => api.chooseLibrary())}>Change…</Button>
            </Row>
          </GroupRow>
          {/* The shelves, in the library's panel under its row: a row holds a label and a control, not a line of tabs, so
              they sit in a box of their own. Each tab carries its total, read as "3 notes". */}
          <div className="settings-shelves">
            <ShelfDrawer total align="start" counts={lib.shelves} own={lib.ownShelves.map((shelf) => ({ own: shelf.folder, name: shelf.name, count: shelf.pages }))} />
          </div>
        </Group>
      ) : (
        <NoLibrary snap={snap} onChange={onChange} attempt={attempt} />
      )}
      {lib?.exists && <Shelves {...props} shelves={lib.ownShelves} />}
      <Group label="After you speak">
        <GroupRow label="File each thought" description={fileModeLine(evening)}>
          <Segmented label="When to file" options={FILE_MODES} value={snap.app.fileMode} onChange={(fileMode) => attemptChange(props, () => api.setApp({ fileMode }))} />
        </GroupRow>
      </Group>
      {/* Tonight waits for a review that is off: new thoughts would wait in the inbox until someone runs it. */}
      {snap.app.fileMode === "evening" && evening && !evening.enabled && (
        <Notice
          title="The evening review is off, so new thoughts stay in the inbox."
          actions={
            <Actions align="start">
              <Button
                size="small"
                variant="primary"
                busy={edits.saving.has(evening.id)}
                onClick={async () => {
                  // The window tells a refusal, which `attempt` answers with undefined, and that is the one telling of it: the
                  // failure `edits` kept would show it a second time under the review on Reviews.
                  if ((await attempt(() => edits.save(evening, { enabled: true }))) === undefined) edits.clearFailure(evening.id);
                }}
              >
                Turn on the evening review
              </Button>
            </Actions>
          }
        >
          They're safe there.
        </Notice>
      )}
      <Group label="Calls">
        <Switch
          label="Offer notes when a call starts"
          description="When another app uses the microphone, Avanzel asks whether to take notes."
          checked={snap.app.offerCallNotes}
          onChange={(offerCallNotes) => attemptChange(props, () => api.setApp({ offerCallNotes }))}
        />
        <VoicesRow {...props} />
        <PeopleRows {...props} />
      </Group>
      <UpdatesGroup {...props} />
      <Group label="Startup">
        <Switch
          label="Open Avanzel when you log in"
          checked={snap.app.launchAtLogin}
          onChange={(launchAtLogin) => attemptChange(props, () => api.setApp({ launchAtLogin }))}
        />
      </Group>
    </Stack>
  );
}
