import { describe, expect, it } from "vitest";
import { lastHeardLine, renamedLine, voicesLine } from "../src/renderer/settings/copy.ts";
import { callWhen, nameTakenLine, sameNameCheck, sameNameQuestion, voiceAskBody, voiceAskLine, voiceQuestion } from "../src/shared/voices.ts";

const NOW = new Date(2026, 11, 1, 21, 0);
const TODAY = new Date(2026, 11, 1, 14, 10).toISOString();
const EARLIER = new Date(2026, 10, 30, 9, 5).toISOString();

describe("the words about voices", () => {
  it("say when a call was: the time today, the day and time before", () => {
    expect(callWhen(TODAY, NOW)).toBe("at 14:10");
    expect(callWhen(EARLIER, NOW)).toBe("on 30 Nov at 09:05");
  });

  it("ask who was on the call, by its app when it is known", () => {
    expect(voiceQuestion({ app: "Zoom", heardAt: TODAY }, NOW)).toBe("Who did you speak with on the Zoom call at 14:10?");
    expect(voiceQuestion({ app: null, heardAt: EARLIER }, NOW)).toBe("Who did you speak with on the call on 30 Nov at 09:05?");
  });

  it("quote what the voice said and the name it sounded like, then say what naming does", () => {
    expect(voiceAskBody({ excerpt: "Shall we start?", maybe: "Mark" })).toBe(
      "They said: “Shall we start?” The voice sounded a little like Mark. Name them once, and later calls will know them.",
    );
    expect(voiceAskBody({ excerpt: "" })).toBe("Name them once, and later calls will know them.");
  });

  it("give the evening review one line when voices wait, and none when they don't", () => {
    expect(voiceAskLine([], NOW)).toBeNull();
    expect(voiceAskLine([{ id: "a", app: "Zoom", heardAt: TODAY, excerpt: "", alike: [] }], NOW)).toBe("Library asks who you spoke with on the Zoom call at 14:10.");
    const two = [
      { id: "a", app: "Zoom", heardAt: TODAY, excerpt: "", alike: [] },
      { id: "b", app: null, heardAt: EARLIER, excerpt: "", alike: [] },
    ];
    expect(voiceAskLine(two, NOW)).toBe("Library asks who you spoke with on 2 calls.");
  });

  it("tell Settings what Avanzel does with voices, where they stay and who it knows", () => {
    expect(voicesLine({ named: 0, unnamed: 0 })).toBe(
      "After a one-to-one call, Avanzel names the person you spoke with by their voice. Voices stay on this Mac, never in your library. Avanzel knows no one by voice yet.",
    );
    expect(voicesLine({ named: 1, unnamed: 2 })).toMatch(/Avanzel knows 1 person by voice\. 2 voices wait for a name in Library\.$/);
    expect(voicesLine({ named: 3, unnamed: 1 })).toMatch(/Avanzel knows 3 people by voice\. 1 voice waits for a name in Library\.$/);
  });

  it("tell whether a name is free, joins someone alike, or asks about someone who sounds different", () => {
    const names = ["Mark", "Anna"];
    expect(sameNameCheck("Vera", null, names, [])).toBe("free");
    expect(sameNameCheck(" mark ", null, names, [])).toBe("ask");
    expect(sameNameCheck("MARK", null, names, ["Mark"])).toBe("join");
    expect(sameNameCheck("Mark", "Mark", names, [])).toBe("same"); // renaming to the name they have: nothing to save
    expect(sameNameCheck("mark", "Mark", names, [])).toBe("free"); // a change of case is a rename
    expect(sameNameCheck("Anna", "Mark", names, [])).toBe("ask");
  });

  it("ask, and say how to tell two people apart, in plain words", () => {
    expect(sameNameQuestion("Mark")).toBe("You already know someone called Mark, whose voice sounds different. Is this the same person?");
    expect(nameTakenLine("Mark")).toBe("Two people can't share a name. Add their surname, or something only they are called, such as Mark from Berlin.");
    expect(lastHeardLine(TODAY, NOW)).toBe("Last heard today");
    expect(lastHeardLine(EARLIER, NOW)).toBe("Last heard 30 November");
    expect(lastHeardLine(new Date(2025, 4, 2).toISOString(), NOW)).toBe("Last heard 2 May 2025");
    const renamed = { from: "Marc", to: "Mark", joined: false, notes: "renamed" } as const;
    expect(renamedLine(renamed, false)).toBe("Renamed Marc to Mark. Your agent fixes the name in your notes.");
    expect(renamedLine(renamed, true)).toBe("Renamed Marc to Mark. Your agent fixes the name in your notes tonight.");
    expect(renamedLine({ ...renamed, joined: true }, false)).toBe("Marc and Mark are one person now. Your agent fixes the name in your notes.");
    expect(renamedLine({ ...renamed, notes: "none" }, false)).toBe("Renamed Marc to Mark.");
    expect(renamedLine({ ...renamed, notes: "failed" }, false)).toBe("Renamed Marc to Mark. Your notes still say Marc, as the library couldn't be changed.");
  });

  it("never exclaim", () => {
    const all = [voiceQuestion({ app: "Zoom", heardAt: TODAY }, NOW), voiceAskBody({ excerpt: "x", maybe: "M" }), voicesLine({ named: 1, unnamed: 1 })];
    for (const line of all) expect(line).not.toContain("!");
  });
});
