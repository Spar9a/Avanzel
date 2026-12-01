import { describe, expect, it } from "vitest";
import { rememberVoicesLine } from "../src/renderer/settings/copy.ts";
import { callWhen, voiceAskBody, voiceAskLine, voiceQuestion } from "../src/shared/voices.ts";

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
    expect(voiceAskLine([{ id: "a", app: "Zoom", heardAt: TODAY, excerpt: "" }], NOW)).toBe("Library asks who you spoke with on the Zoom call at 14:10.");
    const two = [
      { id: "a", app: "Zoom", heardAt: TODAY, excerpt: "" },
      { id: "b", app: null, heardAt: EARLIER, excerpt: "" },
    ];
    expect(voiceAskLine(two, NOW)).toBe("Library asks who you spoke with on 2 calls.");
  });

  it("tell Settings what Remember voices does, who it knows, and that turning it off forgets them", () => {
    const off = rememberVoicesLine(false, { named: 0, unnamed: 0 });
    expect(off).toBe("After a one-to-one call, Avanzel names the person you spoke with by their voice. Voices stay on this Mac, never in your library.");
    expect(rememberVoicesLine(true, { named: 0, unnamed: 0 })).toContain("Avanzel knows no one by voice yet. Turning this off forgets them.");
    expect(rememberVoicesLine(true, { named: 1, unnamed: 2 })).toContain("Avanzel knows 1 person by voice. 2 voices wait for a name in Library.");
    expect(rememberVoicesLine(true, { named: 3, unnamed: 1 })).toContain("Avanzel knows 3 people by voice. 1 voice waits for a name in Library.");
  });

  it("never exclaim", () => {
    const all = [voiceQuestion({ app: "Zoom", heardAt: TODAY }, NOW), voiceAskBody({ excerpt: "x", maybe: "M" }), rememberVoicesLine(true, { named: 1, unnamed: 1 })];
    for (const line of all) expect(line).not.toContain("!");
  });
});
