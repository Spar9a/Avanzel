// What outside agents are told when they connect: the library as it is now, how to use it as their memory, and how to write a
// note the librarian can file. The rules live here once, so the instructions, the `remember` tool, the brief the owner pastes into
// their agent's own instructions and the docs say the same thing.

/** How to use the library as a memory: what to read before working, and what to save without being asked. */
export const MEMORY_RULES = [
  "Use it as your memory of the owner's work, and keep it current yourself.",
  "Read library_overview first, and project_context when you start work on a project; follow its decisions in force, and ask the owner before going against one.",
  "Save each decision when it is made, without being asked: what, why and what it replaces. It is filed as proposed until the owner confirms it.",
].join(" ");

/** How to write a good note, in full: sent in the server's instructions on every connection. */
export const WRITING_RULES = [
  "Search before you remember: don't save what the library already says; if it differs, say what changed and name that page in supersedes.",
  "One thing per note: one decision, preference, fact or open question.",
  "Write it to stand alone, as the librarian won't see your chat: say who and which project, use full dates, name people as the library does.",
  "Suggest the shelf and related pages from what you found.",
  "Tags: library_overview's vocabulary (a tag off it is held for the owner), else its tags.",
  "Put its source in context: project, repo, URL.",
  "After remember, tell the user in one line what you saved.",
  "If the user asked you to check before saving, ask before every remember.",
  "Never save secrets, keys or passwords.",
  "Save what the owner would want kept, not your working notes.",
].join(" ");

/** The writing rules in short, for the `remember` tool's description, which every request pays for. */
export const REMEMBER_RULES =
  "Save decisions as they are made, without being asked. Search first. One thing per note, written to stand alone (who, which project, full dates). Tags from library_overview's vocabulary. Never secrets. Tell the user in one line what you saved.";

const SHELVES_ROOM = 160;

function count(n: number, one: string, many: string): string {
  return `${n} ${n === 1 ? one : many}`;
}

/** The shelves by name, as many as fit in their share of the instructions, then how many more there are. */
function shelfList(shelves: readonly string[]): string {
  const shown: string[] = [];
  for (const [index, shelf] of shelves.entries()) {
    const left = shelves.length - index - 1;
    const tail = left > 0 ? `, and ${left} more`.length : 0;
    if ([...shown, shelf].join(", ").length + tail > SHELVES_ROOM) {
      if (shown.length === 0) return `${shelves.length} (library_overview lists them)`;
      return `${shown.join(", ")}, and ${shelves.length - shown.length} more`;
    }
    shown.push(shelf);
  }
  return shown.join(", ");
}

/** The instructions for one connection (about 200 words), built from the library's state when the agent connects. */
export function serverInstructions(state: { shelves: string[]; pages: number; waiting: number; eveningReviewOn: boolean }): string {
  const waiting = `${count(state.waiting, "note", "notes")} from agents ${state.waiting === 1 ? "waits" : "wait"} to be filed`;
  return [
    `This is the owner's Avanzel library, kept by its librarian. Shelves: ${shelfList(state.shelves)}.`,
    `It has ${count(state.pages, "page", "pages")}; ${waiting}, and the evening review is ${state.eveningReviewOn ? "on" : "off"}.`,
    MEMORY_RULES,
    WRITING_RULES,
  ].join(" ");
}

/**
 * What the owner pastes into their agent's own instructions (CLAUDE.md, AGENTS.md, a rules file), where it weighs more than anything a
 * server says on connecting: the library is the agent's memory, read before working and written to without being asked. In the owner's
 * voice, as those files are. Markdown, with a heading of its own so it sits under whatever the file already has.
 */
export const AGENT_BRIEF = `## Avanzel is your memory

Avanzel is my library: projects, decisions, people and meetings, linked to one another. You reach it through the avanzel MCP tools. Use it as your memory, and keep it current yourself, without being asked.

Before you work:

- Call \`library_overview\`, then \`project_context\` for the project you are working on. It gives the project's state, its decisions, its people, its calls and their open to-dos.
- Follow the decisions in force. If the task goes against one, stop and ask me which of them changes.
- Before you choose between options, \`search\` for what I already decided or prefer. \`read_page\` ends with the pages that link to a page: follow them.

While you work, call \`remember\` at once, one note for each, when:

- you or I make a decision: what was decided, why, what else was considered, and in \`supersedes\` the page it replaces;
- I state a preference, a constraint, or a fact about a person or a project;
- a piece of work ends: what was done, where it is (branch, pull request) and what is left;
- a question stays open that only I can answer.

In every note:

- name the project in \`context\` (\`project\`, \`repo\`, \`url\`) and the pages it relates to in \`related\`, so it is linked to them;
- write it to stand alone, with full dates and people named as the library names them;
- choose tags from \`library_overview\`.

Never save secrets, your working notes, or what the library already says. A decision you save is filed as proposed until I confirm it. Tell me in one line what you saved.
`;
