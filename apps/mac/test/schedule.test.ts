import { describe, expect, it } from "vitest";
import {
  MAX_TIMER_MS,
  dueTasks,
  eveningStopped,
  markChecked,
  markRan,
  normalizeRunState,
  resetMarginMs,
  reviewTime,
  savedNote,
  signInPollMs,
  signInWatchMs,
  splitWaits,
  timerDelay,
  undoneNote,
  withWait,
  type LimitWait,
  type RunState,
} from "../src/main/schedule.ts";

// Daily at 21:00, local time.
const lastDue = (_schedule: string, now: Date) => {
  const due = new Date(now);
  due.setHours(21, 0, 0, 0);
  if (due > now) due.setDate(due.getDate() - 1);
  return due;
};
const task = { id: "evening-review", schedule: "daily 21:00", enabled: true };

describe("shadow task scheduling", () => {
  it("does not run a task the first time it is seen, only remembers it", () => {
    const now = new Date(2026, 9, 20, 23, 0);
    expect(dueTasks([task], {}, now, lastDue)).toEqual({ due: [], baseline: ["evening-review"] });
  });

  it("runs once when the scheduled time has passed since the last run", () => {
    const state = { "evening-review": new Date(2026, 9, 19, 21, 1).toISOString() };
    expect(dueTasks([task], state, new Date(2026, 9, 20, 20, 59), lastDue).due).toEqual([]);
    expect(dueTasks([task], state, new Date(2026, 9, 20, 21, 0), lastDue).due).toEqual(["evening-review"]);
  });

  it("runs a missed run exactly once after the Mac wakes up", () => {
    // Asleep from 18:00 until 08:00 the next morning: one catch-up run, then nothing until 21:00.
    const state: Record<string, string> = { "evening-review": new Date(2026, 9, 19, 21, 0).toISOString() };
    const wake = new Date(2026, 9, 21, 8, 0);
    expect(dueTasks([task], state, wake, lastDue).due).toEqual(["evening-review"]);
    state["evening-review"] = wake.toISOString();
    expect(dueTasks([task], state, new Date(2026, 9, 21, 12, 0), lastDue).due).toEqual([]);
  });

  it("skips disabled tasks", () => {
    const state = { "evening-review": new Date(2026, 9, 19, 21, 0).toISOString() };
    expect(dueTasks([{ ...task, enabled: false }], state, new Date(2026, 9, 20, 22, 0), lastDue).due).toEqual([]);
  });
});

describe("run state", () => {
  const waiting = [
    { capture: "/libs/a/inbox/2026-10-25-100000-one.md", agent: "claude", until: 1_792_532_460_000 },
    { capture: "/libs/a/inbox/2026-10-25-100500-two.md", agent: "codex", until: 1_792_536_000_000 },
  ];

  it("remembers a first sighting without pretending the task ran", () => {
    const now = new Date(2026, 9, 20, 23, 0);
    const state = markChecked({ checked: {}, ran: {}, waiting: [], durations: {} }, ["evening-review"], now);
    expect(state.checked["evening-review"]).toBe(now.toISOString());
    expect(state.ran).toEqual({});
  });

  it("records a real run as both checked and ran", () => {
    const now = new Date(2026, 9, 20, 21, 0);
    const state = markRan({ checked: {}, ran: {}, waiting: [], durations: {} }, "evening-review", now);
    expect(state).toEqual({ checked: { "evening-review": now.toISOString() }, ran: { "evening-review": now.toISOString() }, waiting: [], durations: {} });
  });

  it("keeps the usage-limit waits when a task is checked or ran", () => {
    // tick() and runTask write these back whole: a state that loses its waits would lose the notes' promise.
    const before: RunState = { checked: {}, ran: {}, waiting, durations: {} };
    const now = new Date(2026, 9, 20, 21, 0);
    expect(markChecked(before, ["evening-review"], now).waiting).toEqual(waiting);
    expect(markRan(before, "evening-review", now).waiting).toEqual(waiting);
    // ... as copies: the state they were made from is not the one they hand on
    expect(markChecked(before, [], now).waiting).not.toBe(before.waiting);
    expect(markRan(before, "evening-review", now).waiting[0]).not.toBe(before.waiting[0]);
  });

  it("reads old state files that only had lastRun", () => {
    expect(normalizeRunState({ lastRun: { a: "2026-10-19T21:00:00.000Z" } })).toEqual({
      checked: { a: "2026-10-19T21:00:00.000Z" },
      ran: { a: "2026-10-19T21:00:00.000Z" },
      waiting: [],
      durations: {},
    });
    expect(normalizeRunState("junk")).toEqual({ checked: {}, ran: {}, waiting: [], durations: {} });
  });

  it("reads the waits it is given, keeping good entries and dropping malformed ones", () => {
    const [one, two] = waiting;
    expect(normalizeRunState({ checked: {}, ran: {}, waiting })).toEqual({ checked: {}, ran: {}, waiting, durations: {} });
    expect(
      normalizeRunState({
        checked: { a: "2026-10-19T21:00:00.000Z" },
        ran: {},
        waiting: [
          one,
          { capture: "/libs/a/inbox/x.md", agent: "claude" }, // no time
          { capture: "/libs/a/inbox/x.md", agent: "claude", until: Number.NaN },
          { capture: "/libs/a/inbox/x.md", agent: "", until: 1 }, // no agent
          { capture: "", agent: "claude", until: 1 }, // no note
          { capture: "/libs/a/inbox/x.md", agent: 4, until: 1 },
          [],
          null,
          { ...two, extra: "dropped" }, // a good wait with something more: only what a wait is stays
        ],
      }),
    ).toEqual({ checked: { a: "2026-10-19T21:00:00.000Z" }, ran: {}, waiting: [one, two], durations: {} });
    expect(normalizeRunState({ checked: {}, ran: {}, waiting: { capture: "x" } }).waiting).toEqual([]);
    expect(normalizeRunState({ checked: {}, ran: {} }).waiting).toEqual([]);
  });
});

describe("usage-limit waits", () => {
  const wait = (capture: string, agent: string, until: number): LimitWait => ({ capture, agent, until });

  it("tells the waits whose time has come from the others, a wait due at this very moment being due", () => {
    const early = wait("/inbox/a.md", "claude", 1_000);
    const exact = wait("/inbox/b.md", "claude", 2_000);
    const late = wait("/inbox/c.md", "codex", 2_001);
    expect(splitWaits([late, exact, early], 2_000)).toEqual({ due: [exact, early], later: [late] });
    expect(splitWaits([], 2_000)).toEqual({ due: [], later: [] });
  });

  it("adds a wait in place of any for the same note and agent, and leaves the other agent's", () => {
    const claude = wait("/inbox/a.md", "claude", 1_000);
    const codex = wait("/inbox/a.md", "codex", 5_000);
    const other = wait("/inbox/b.md", "claude", 3_000);
    const before = [claude, codex, other];
    expect(withWait(before, wait("/inbox/a.md", "claude", 9_000))).toEqual([codex, other, wait("/inbox/a.md", "claude", 9_000)]);
    expect(withWait(before, wait("/inbox/c.md", "claude", 9_000))).toEqual([claude, codex, other, wait("/inbox/c.md", "claude", 9_000)]);
    expect(before).toEqual([claude, codex, other]); // the list it was given is left as it was
  });

  it("sets a timer for the time left, never more than a timer can hold", () => {
    expect(timerDelay(10_000, 4_000)).toBe(6_000);
    expect(timerDelay(4_000, 4_000)).toBe(0);
    expect(timerDelay(1_000, 4_000)).toBe(0); // already past: at once
    expect(timerDelay(4_000 + MAX_TIMER_MS, 4_000)).toBe(MAX_TIMER_MS);
    expect(timerDelay(4_000 + MAX_TIMER_MS + 1, 4_000)).toBe(MAX_TIMER_MS); // a timer set beyond that fires at once; it is set again when it fires
    expect(MAX_TIMER_MS).toBe(2_147_483_647);
  });
});

describe("the times tests can shorten", () => {
  const test = { AVANZEL_TEST: "1" };

  it("is a minute after a reset, 10 s between sign-in looks, and 30 min of looking", () => {
    expect(resetMarginMs({})).toBe(60_000);
    expect(signInPollMs({})).toBe(10_000);
    expect(signInWatchMs({})).toBe(1_800_000);
  });

  it("reads the variables only under AVANZEL_TEST=1", () => {
    const set = { AVANZEL_RESET_MARGIN_MS: "0", AVANZEL_SIGNIN_POLL_MS: "500", AVANZEL_SIGNIN_WATCH_MS: "1500" };
    expect(resetMarginMs(set)).toBe(60_000);
    expect(signInPollMs(set)).toBe(10_000);
    expect(signInWatchMs(set)).toBe(1_800_000);
    expect(resetMarginMs({ ...set, AVANZEL_TEST: "0" })).toBe(60_000);
    expect(resetMarginMs({ ...set, ...test })).toBe(0); // no time at all after the reset is allowed
    expect(signInPollMs({ ...set, ...test })).toBe(500);
    expect(signInWatchMs({ ...set, ...test })).toBe(1_500);
  });

  it("keeps the default for a value that is no time", () => {
    for (const value of ["", "soon", "-5", "NaN", "Infinity"]) {
      expect(resetMarginMs({ ...test, AVANZEL_RESET_MARGIN_MS: value })).toBe(60_000);
    }
    for (const value of ["", "soon", "0", "-5", "NaN", "Infinity"]) {
      expect(signInPollMs({ ...test, AVANZEL_SIGNIN_POLL_MS: value })).toBe(10_000); // looking every 0 ms would be a busy loop
      expect(signInWatchMs({ ...test, AVANZEL_SIGNIN_WATCH_MS: value })).toBe(1_800_000);
    }
  });
});

/**
 * Schedules neither sentence can word. Main sends only what the engine formats, but a task a person edits may leave one. A day
 * that is no day's short name is among them, and so are "constructor" and "toString", which every object has as a property.
 */
const UNREADABLE = [
  "", "every day", "monthly 1 10:00", "daily 9pm", "daily 21:00 sharp", "weekly sun", "weekly funday 18:00",
  "weekly constructor 18:00", "weekly toString 18:00",
];

describe("what a thought saved for the evening review says", () => {
  it("names the review's own time while it is on, as General says when it runs", () => {
    expect(savedNote({ schedule: "daily 21:00", enabled: true })).toBe("Saved to the inbox for the evening review at 21:00.");
    expect(savedNote({ schedule: "daily 07:30", enabled: true })).toBe("Saved to the inbox for the evening review at 07:30.");
    expect(savedNote({ schedule: "weekly sun 18:00", enabled: true })).toBe("Saved to the inbox for the evening review on Sundays at 18:00.");
  });

  it("promises no review while it is off, or when the library has none: nothing files the thought by itself", () => {
    expect(savedNote({ schedule: "daily 21:00", enabled: false })).toBe("Saved to the inbox.");
    expect(savedNote(null)).toBe("Saved to the inbox.");
  });

  it("names no time for a review whose schedule it can't read, and still promises the review", () => {
    for (const schedule of UNREADABLE) expect(savedNote({ schedule, enabled: true }), schedule).toBe("Saved to the inbox for the evening review.");
  });
});

describe("when the evening review files a note that Stop left in the inbox", () => {
  it("words the review's own time while it is on: at the hour, and on its day for a weekly one", () => {
    expect(reviewTime({ schedule: "daily 21:00", enabled: true })).toBe("at 21:00");
    expect(reviewTime({ schedule: "daily 07:30", enabled: true })).toBe("at 07:30");
    expect(reviewTime({ schedule: "weekly sun 18:00", enabled: true })).toBe("on Sundays at 18:00");
    expect(reviewTime({ schedule: "weekly mon 09:15", enabled: true })).toBe("on Mondays at 09:15");
  });

  it("is empty for a schedule it can't read, so that the sentence names no time", () => {
    for (const schedule of UNREADABLE) expect(reviewTime({ schedule, enabled: true }), schedule).toBe("");
  });

  it("is null while the review is off, or when the library has none: nothing files the note by itself", () => {
    expect(reviewTime({ schedule: "daily 21:00", enabled: false })).toBeNull();
    expect(reviewTime({ schedule: "weekly sun 18:00", enabled: false })).toBeNull();
    expect(reviewTime({ schedule: "not a schedule", enabled: false })).toBeNull(); // off wins over a schedule nobody reads
    expect(reviewTime(null)).toBeNull();
  });

  it("reads a schedule as savedNote does: the same time, in the same words", () => {
    // The days and hours savedNote names are the ones reviewTime names, for every day of the week, and savedNote words them as it does.
    for (const [short, long] of Object.entries({ mon: "Mondays", tue: "Tuesdays", wed: "Wednesdays", thu: "Thursdays", fri: "Fridays", sat: "Saturdays", sun: "Sundays" })) {
      const review = { schedule: `weekly ${short} 06:05`, enabled: true };
      expect(reviewTime(review)).toBe(`on ${long} at 06:05`);
      expect(savedNote(review)).toBe(`Saved to the inbox for the evening review on ${long} at 06:05.`);
    }
  });
});

describe("what the capsule says once a filing is undone", () => {
  it("says the words are back in the inbox, and names when the evening review files them, as the review's schedule says", () => {
    expect(undoneNote({ schedule: "daily 21:00", enabled: true })).toBe("Your words are back in the inbox for the evening review at 21:00.");
    expect(undoneNote({ schedule: "daily 07:30", enabled: true })).toBe("Your words are back in the inbox for the evening review at 07:30.");
    expect(undoneNote({ schedule: "weekly sun 18:00", enabled: true })).toBe("Your words are back in the inbox for the evening review on Sundays at 18:00.");
  });

  it("names no time for a review whose schedule it can't read, and still names the review", () => {
    for (const schedule of UNREADABLE) expect(undoneNote({ schedule, enabled: true }), schedule).toBe("Your words are back in the inbox for the evening review.");
  });

  it("names no review while it is off, or when the library has none: nothing files the words by itself", () => {
    expect(undoneNote({ schedule: "daily 21:00", enabled: false })).toBe("Your words are back in the inbox.");
    expect(undoneNote({ schedule: "weekly sun 18:00", enabled: false })).toBe("Your words are back in the inbox.");
    expect(undoneNote({ schedule: "not a schedule", enabled: false })).toBe("Your words are back in the inbox."); // off wins over a schedule nobody reads
    expect(undoneNote(null)).toBe("Your words are back in the inbox.");
  });

  it("words the time as the Stopped cards do, for every day of the week, and never says tonight", () => {
    for (const [short, long] of Object.entries({ mon: "Mondays", tue: "Tuesdays", wed: "Wednesdays", thu: "Thursdays", fri: "Fridays", sat: "Saturdays", sun: "Sundays" })) {
      const review = { schedule: `weekly ${short} 06:05`, enabled: true };
      expect(undoneNote(review)).toBe(`Your words are back in the inbox for the evening review ${reviewTime(review)}.`);
      expect(undoneNote(review)).toBe(`Your words are back in the inbox for the evening review on ${long} at 06:05.`);
    }
    for (const review of [null, { schedule: "daily 21:00", enabled: true }, { schedule: "nonsense", enabled: true }]) expect(undoneNote(review)).not.toMatch(/tonight/i);
  });

  it("does not say Undone again: the bar above it does, and the note starts at where the words are", () => {
    for (const review of [null, { schedule: "daily 21:00", enabled: true }, { schedule: "weekly sun 18:00", enabled: true }, { schedule: "nonsense", enabled: true }]) {
      expect(undoneNote(review)).not.toMatch(/undone/i);
      expect(undoneNote(review)).toMatch(/^Your words are back in the inbox/);
    }
  });

  it("is written as the design rules ask: a sentence, no “!”, no three dots", () => {
    for (const review of [null, { schedule: "daily 21:00", enabled: true }, { schedule: "weekly sun 18:00", enabled: true }, { schedule: "nonsense", enabled: true }]) {
      const note = undoneNote(review);
      expect(note).toMatch(/^\p{Lu}/u);
      expect(note).not.toContain("!");
      expect(note).not.toContain("...");
      expect(note).toMatch(/\.$/);
    }
  });
});

describe("the capsule's cards say where the words wait and when the review files them in one way", () => {
  const REVIEWS = [
    null,
    { schedule: "daily 21:00", enabled: true },
    { schedule: "weekly sun 18:00", enabled: true },
    { schedule: "weekly mon 06:05", enabled: true },
    { schedule: "nonsense", enabled: true },
    { schedule: "daily 21:00", enabled: false },
  ];

  it("name the time as reviewTime words it: the Saved card and the Undone card carry it whole", () => {
    for (const review of REVIEWS) {
      const when = reviewTime(review);
      if (when === null) continue;
      expect(savedNote(review), JSON.stringify(review)).toBe(`Saved to the inbox for the evening review${when === "" ? "" : ` ${when}`}.`);
      expect(undoneNote(review), JSON.stringify(review)).toBe(`Your words are back in the inbox for the evening review${when === "" ? "" : ` ${when}`}.`);
    }
  });

  it("never say that the words are in your inbox: it is the inbox, as the design system writes it", () => {
    for (const review of REVIEWS) {
      expect(savedNote(review), JSON.stringify(review)).not.toMatch(/your inbox/i);
      expect(undoneNote(review), JSON.stringify(review)).not.toMatch(/your inbox/i);
      expect(savedNote(review), JSON.stringify(review)).toContain("the inbox");
      expect(undoneNote(review), JSON.stringify(review)).toContain("the inbox");
    }
  });

  it("never put a comma, or a bare day, where the others say “on Sundays at 18:00”", () => {
    const weekly = { schedule: "weekly sun 18:00", enabled: true };
    expect(savedNote(weekly)).not.toContain(", Sundays");
    expect(savedNote(weekly)).toContain("on Sundays at 18:00");
    expect(undoneNote(weekly)).toContain("on Sundays at 18:00");
  });
});

describe("eveningStopped", () => {
  const filed = { ok: true, commit: "a", changes: { empty: false } };
  const failed = { ok: false, commit: null, changes: { empty: true } };
  const leftBehind = { ok: false, commit: "b", changes: { empty: false } };

  it("says what was filed before the Stop, and what waits", () => {
    expect(eveningStopped([], 1)).toBe("Nothing was filed. 1 note waits in the inbox.");
    expect(eveningStopped([filed], 0)).toBe("1 thought filed.");
    expect(eveningStopped([filed, failed, filed], 28)).toBe("2 thoughts filed. 28 notes wait in the inbox.");
  });

  it("says when the last note's changes couldn't be taken back", () => {
    expect(eveningStopped([filed, leftBehind], 2)).toBe("1 thought filed. What it had changed for the last note stays in your library. 2 notes wait in the inbox.");
  });
});
