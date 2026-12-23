# Agents

Avanzel runs your agent non-interactively, inside the library folder, with the narrowest
permissions each CLI offers:

| Agent | How Avanzel runs it |
|---|---|
| Claude Code | In the Mac app, `claude -p … --output-format stream-json --verbose --tools Read,Write,Edit,Glob,Grep --permission-mode acceptEdits --strict-mcp-config --settings <guard>`: file tools only, no shell, no web, none of your MCP servers, and the write guard described below (read-only tools for `ask`). The Python command line still runs `claude -p … --output-format text`, without the guard |
| Codex | `codex exec --cd <library> --sandbox workspace-write` (`read-only` for `ask`) |
| OpenCode | `opencode run --dir <library>`; the library's `opencode.json` denies bash and web access |
| Cursor Agent | `cursor-agent -p --force` (without `--force` for `ask`); untested so far |
| Gemini CLI | `gemini -p … --approval-mode auto_edit`; experimental, untested |

`harness = "auto"` picks the first installed of claude → codex → opencode → cursor-agent → gemini.
Configure it in `<library>/.avanzel/config.toml`, including a cheaper model per agent and any
other CLI:

```toml
harness = "codex"

[models]
claude = "sonnet"

[harnesses.my-agent]
headless = ["my-agent", "run", "{prompt}"]
interactive = ["my-agent"]
```

A library can file with a different agent than the one it asks, reviews and studies with. Name it in
`file_harness`, for example a small model made only for filing:

```toml
harness = "claude"
file_harness = "my-filer"

[harnesses.my-filer]
headless = ["my-filer", "{prompt}"]
interactive = ["my-filer"]
```

Every capture is then filed by `my-filer`, in the evening review too. A failure card's "File it with …
now" still files that one note with the agent you pick. Leave `file_harness` empty to file with `harness`.
`file_harness = "librarian"` names Avanzel's own model, below, which needs no `[harnesses]` table.

## Avanzel's own model

Settings → Agents → **File with Avanzel's own model** files your thoughts with Avanzel librarian, a
small model made only for filing, which runs on this Mac. It is off until you turn it on. Download it
first, under the switch: 3.2 GB, once (see [Voice](voice.md) for where it comes from). It needs about
4.5 GB of memory while it files, nothing to install and no sign-in, and its server stops after ten idle
minutes.

Thoughts are then filed in seconds, in the evening review too. Asking, the weekly review and studying
keep the library's agent (`harness`). A library that uses a private model can file with it as well,
since it sends nothing off this Mac.

The switch sets the library's `file_harness` to `librarian`, and turning it off empties it. If
`file_harness` already names an agent of your own, the switch says so, and replaces it only when you
turn it on. Remove download takes the model off this Mac and turns the switch off.

In a library that uses a private model, Avanzel runs only the agents it can point at that model, and
refuses any other command, since nothing says where it sends what it reads. A command that runs its
own model on this Mac says so with `local = true` in its `[harnesses.…]` table, and is then allowed.
