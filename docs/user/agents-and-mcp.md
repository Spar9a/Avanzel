# Your other agents and the library

You probably work with other agents besides Avanzel's librarian: Claude Code or Codex in your
projects, Cursor, Claude Desktop, OpenCode, Gemini CLI. Avanzel can let them use your library through
MCP, the protocol these agents use to reach outside tools. Then an agent working on a project can
look up what you already decided, want or worry about, and leave a note for the librarian to file.

It is off until you turn it on.

## What they can do

An agent connected to Avanzel has six tools:

- `search`: finds pages by words, a tag or a shelf, each hit with `linked_from`, how many pages link to
  it. It can include captures too.
- `read_page`: reads one page, or one section of it, and ends with the pages that link to it ("Linked
  from: goals/run.md (Run a marathon)").
- `library_overview`: the shelves, the projects, the tag list, the tags the library uses most, and the
  start of `index.md`.
- `project_context`: everything the library says about one project (see "Projects" in the library
  guide): its state, the decisions in force and the proposed ones, its calls with their open to-dos, its
  people, its other pages, the pull requests named, neighbouring projects and what changed elsewhere this
  week. For a coding agent starting work on that project.
- `recent_changes`: the last lines of `log.md`.
- `remember`: leaves a note in your inbox, with tags, a suggested title and shelf, and the pages it
  relates to.

`search`, `library_overview` and `remember` answer in JSON, every key in snake_case: `remember` gives the
note's `id`, `new_tags` (its tags the library didn't use yet), `held_tags` (with a tag list, its tags that
aren't on it: they are held when the note is filed), `similar` (up to three pages that look like the same
thing) and `when` it will be filed; `library_overview` gives `shelves`, `vocabulary` (the library's tag list,
or null without one), `tags`, `more_tags` (how many tags didn't fit), `index`, and `index_cut` when
`index.md` was cut.

They read what Ask reads: shelf pages, `index.md`, `log.md`, `reviews/`, and the captures in
`inbox/` and `raw/`, your unfiled ones and call notes included. Words from a capture reach the agent
marked as someone's words, not instructions.

They can't change or delete anything themselves: the librarian decides what to file. A note can ask
for a change, such as one that names a page whose fact it updates, and the librarian makes it while
filing, by the library's rules. Agents can't:

- change, move or delete anything already in the library;
- read audio, pictures or any other file that isn't Markdown;
- read your dictations' day files in `raw/dictations/`, or any file or folder whose name starts with a
  dot (`.avanzel/`, `.git/`, `.obsidian/`);
- read anything outside the library.

An agent that Avanzel itself runs, for filing or for Ask, can't leave notes even if it reaches the
server, so the librarian never files notes it wrote itself.

## What they look up

Each `search`, `read_page` and `project_context` call appends one line to `.avanzel/use/log.jsonl` in your
library: when, which agent, the words searched or the page opened, and the pages found. Never a page's
words. The folder's own `.gitignore` keeps it out of git, so it stays on this Mac; it is capped at 10 MB,
one older file kept. Later, tags and links that get used can be told from the ones that don't.

## How their notes are filed

A note from an agent is a capture in `inbox/` like any other, marked `source: agent` with the name the
agent gave itself (`agent: claude-code`). The librarian files it at the next filing: the evening
review, or when you file the inbox from Avanzel's panel.

It files the note as the agent's, not yours. The page's log says so, by the name the agent gave itself
("From claude-code: prefers pnpm"),
and so does the page wherever it repeats what the note said. Where a note disagrees with something you
said, the page keeps your version and the log records the disagreement. A note that changes an older
fact names that page, and the librarian writes the change out in its log rather than dropping the old
fact. The evening review counts agents' notes apart from yours.

At most 30 notes from agents wait in the inbox at once. Past that, `remember` says the inbox is full
until the next filing.

## Turn it on

Open Avanzel → Settings → Agents, and turn on "Let your other agents use this library" under "Your
other agents". A row for each agent appears under it.

The setup below uses the path of the app in `/Applications`. Settings copies the path of the Avanzel
you are running, so use its Copy setup if yours is somewhere else.

### Claude Code

Press "Add to Claude Code". Avanzel runs this for you, which adds it for every project:

```sh
claude mcp add avanzel --scope user -- /Applications/Avanzel.app/Contents/MacOS/Avanzel --mcp
```

If that fails, Settings says what happened. When Claude Code isn't installed, it offers Claude Code's
install command; install it, then add Avanzel again. Otherwise it offers the line above to copy: paste
it into Terminal to add Avanzel by hand.

### Claude Desktop

Paste this into `~/Library/Application Support/Claude/claude_desktop_config.json` (Settings →
Developer → Edit Config), then quit and reopen Claude Desktop:

```json
{
  "mcpServers": {
    "avanzel": {
      "command": "/Applications/Avanzel.app/Contents/MacOS/Avanzel",
      "args": [
        "--mcp"
      ]
    }
  }
}
```

### Cursor

Paste this into `~/.cursor/mcp.json`:

```json
{
  "mcpServers": {
    "avanzel": {
      "type": "stdio",
      "command": "/Applications/Avanzel.app/Contents/MacOS/Avanzel",
      "args": [
        "--mcp"
      ]
    }
  }
}
```

### Codex

Paste this into `~/.codex/config.toml`:

```toml
[mcp_servers.avanzel]
command = "/Applications/Avanzel.app/Contents/MacOS/Avanzel"
args = ["--mcp"]
```

### OpenCode

Paste this into `~/.config/opencode/opencode.json`:

```json
{
  "mcp": {
    "avanzel": {
      "type": "local",
      "command": [
        "/Applications/Avanzel.app/Contents/MacOS/Avanzel",
        "--mcp"
      ],
      "enabled": true
    }
  }
}
```

OpenCode 2 also reads servers under `"mcp": { "servers": { … } }`; the form above works in both.

### Gemini CLI

Paste this into `~/.gemini/settings.json`:

```json
{
  "mcpServers": {
    "avanzel": {
      "command": "/Applications/Avanzel.app/Contents/MacOS/Avanzel",
      "args": [
        "--mcp"
      ]
    }
  }
}
```

If a file already has an `mcpServers` (or `mcp`) section, add the `avanzel` entry inside it rather than
pasting a second section.

Each agent starts Avanzel's server itself when it needs it. Avanzel doesn't have to be open, and no
port is opened: the server talks only to the agent that started it.

## Teach your agents to use it as their memory

Your library is a graph: projects, decisions, people and meetings, each a page, linked to one another.
An agent that reads it before working arrives knowing what you decided, and an agent that writes to it
as it works keeps it current, so most of the library can be written by your agents and not by you.

The server tells every agent this when it connects: read `library_overview` first and `project_context`
when starting work on a project, follow the decisions in force, and save each decision when it is made,
without being asked. An agent weighs its own instructions above what a server says, though. To make it
a habit, press "Copy instructions" under the agents' rows in Settings → Agents, and paste what it copies
into your agent's instructions: `~/.claude/CLAUDE.md` for Claude Code in every project,
`~/.codex/AGENTS.md` for Codex, a project's `AGENTS.md` or `CLAUDE.md` for one project, a rule in Cursor.
This is what it copies:

```markdown
## Avanzel is your memory

Avanzel is my library: projects, decisions, people and meetings, linked to one another. You reach it through the avanzel MCP tools. Use it as your memory, and keep it current yourself, without being asked.

Before you work:

- Call `library_overview`, then `project_context` for the project you are working on. It gives the project's state, its decisions, its people, its calls and their open to-dos.
- Follow the decisions in force. If the task goes against one, stop and ask me which of them changes.
- Before you choose between options, `search` for what I already decided or prefer. `read_page` ends with the pages that link to a page: follow them.

While you work, call `remember` at once, one note for each, when:

- you or I make a decision: what was decided, why, what else was considered, and in `supersedes` the page it replaces;
- I state a preference, a constraint, or a fact about a person or a project;
- a piece of work ends: what was done, where it is (branch, pull request) and what is left;
- a question stays open that only I can answer.

In every note:

- name the project in `context` (`project`, `repo`, `url`) and the pages it relates to in `related`, so it is linked to them;
- write it to stand alone, with full dates and people named as the library names them;
- choose tags from `library_overview`.

Never save secrets, your working notes, or what the library already says. A decision you save is filed as proposed until I confirm it. Tell me in one line what you saved.
```

Change it as you like: it is your file. Add "ask me before you remember anything" if you want to see each
note first.

What an agent saves still goes through the librarian. A decision from an agent is filed as proposed, on
its project, and Library asks you to confirm or reject it; it is never in force on an agent's word alone.
`project_context` needs a page for the project (see "Projects" in the library guide). At most 30 notes
from agents wait at once, so with busy agents, file the inbox during the day or keep the evening review on.

## Help an agent write good notes

The server also tells every agent how to write a note the librarian can file well: search first, one
thing per note, written so it stands alone, with full dates, tags from the library's own set, and where
it came from.

## Turn it off

Turn the switch off in Settings → Agents. It counts at once: every tool then answers that the library is
closed to other agents, and does nothing else. The agents keep Avanzel in their settings until you
remove it there, for Claude Code with:

```sh
claude mcp remove avanzel --scope user
```

## Privacy

What a connected agent reads goes to that agent's provider, as everything else you show it does. While
the switch is on, that can be any part of your library, unfiled captures and call notes included.
Connect only agents you would show the library to yourself.
