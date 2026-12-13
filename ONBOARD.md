# Onboard someone to Avanzel

You are an agent, and the person who sent you this file is new to Avanzel. Set it up with them on
their Mac, then teach them to use it. Work through the steps in order, one at a time, and finish
each before you start the next.

You guide and the person clicks: Avanzel is a menu bar app, and its setup window, its Settings and
macOS's permission prompts are theirs to answer. Run a shell command yourself when you have a
shell; otherwise give them the command, or the clicks that do the same. Ask before you install or
download anything.

## What Avanzel is

Tell them this in your own words before you start.

Avanzel is a voice-first second brain for macOS. The person says a thought out loud, or types it. A
speech model on their Mac turns it into text. Then an agent acts as their librarian: it files the
thought onto a shelf of a private library (goals, ideas, problems, memories, people, topics,
meetings), links it to what is already there, and later answers questions about it. The library is
a folder of Markdown files, `~/Avanzel` by default, which opens in Obsidian and keeps a git
history, so every filing can be undone. There is no Avanzel account and no Avanzel server.

## 1. Check the Mac

Find out, and tell the person what you found:

- **Apple silicon**: `uname -m` prints `arm64`. Avanzel has no Intel build; on an Intel Mac, stop
  here and say so.
- **macOS version**: `sw_vers -productVersion`. Notes on a call need 14.2 or later.
- **Memory**: `sysctl -n hw.memsize`, in bytes. It decides whether the model on this Mac is on
  offer in step 2.
- **Agents installed**: `command -v claude codex opencode pi cursor-agent gemini`.
- **git**: `xcode-select -p` succeeds. Without git nothing can be undone; setup offers
  **Install git**.

Done when you know all five.

## 2. Ask where their thoughts are processed

This is the one decision that is theirs alone, so ask it before anything is installed, and wait for
the answer. Lay it out plainly.

The same in every case: their voice becomes text on the Mac and no audio leaves it, and the library
stays a folder on their disk.

What differs is where the librarian's model runs. Filing a thought and asking a question send that
thought's text and the pages it touches to that model.

| Choice | Where the text goes | What it takes | Good for |
|---|---|---|---|
| **An agent they already pay for** (the default) | To the provider of their agent CLI: Claude Code, Codex, OpenCode or Cursor Agent. The same trust they already give it for code | That CLI, installed and signed in. Reviews run on their plan and may count toward its usage limit | The best filing and answers, no extra download |
| **Fully on this Mac** | Nowhere. Avanzel runs Qwen3.5-4B (Apache 2.0) itself, and it works offline | A 2.7 GB download, about 5 GB of memory while it runs, a Mac with 8 GB or more, and one of pi, OpenCode, Claude Code or Codex installed to drive it | Thoughts and calls that must not leave the Mac. It is a small model: expect plainer filing and slower, weaker answers than a provider's model gives |
| **Their own server** | To a server they name: another model on this Mac, a company server, a hosted model of their choice | Its address, model name and key, and an agent that speaks it: pi or OpenCode for OpenAI chat completions, Claude Code for Anthropic Messages, Codex for OpenAI Responses | People who already run a model somewhere |

Recommend from what you learned in step 1 and what they tell you about their notes. With less than
8 GB of memory, offer only the first and the third. If they can't decide, suggest the default: the
choice is a switch in Settings and can be changed any day.

Done when they have named one of the three.

## 3. Get an agent ready

Avanzel drives an agent CLI in every case, the model on this Mac included, and setup needs one that
is installed and answers.

If step 1 found none, install the one they choose:

- Claude Code: `curl -fsSL https://claude.ai/install.sh | bash`
- Codex: `curl -fsSL https://chatgpt.com/codex/install.sh | sh`
- OpenCode, pi, Cursor Agent: follow that agent's own install page.

Signing in is interactive, so the person does it: they run the agent once in Terminal (`claude`,
`codex`, `opencode`) and follow it.

Done when one agent answers a one-line question, such as `claude -p hi` or `codex exec hi`.

## 4. Install Avanzel

Download the latest `Avanzel-<version>-arm64.dmg` from
<https://github.com/Spar9a/Avanzel/releases/latest>, check it against `SHA256SUMS.txt` from the
same release (`shasum -a 256`), and have the person drag Avanzel into Applications and open it. The
app is signed and notarized, and it updates itself afterwards.

Done when the setup window is open.

## 5. Go through setup with them

Setup is a few short steps, and Zel, the app's small character, leads them. Stay beside the person
and explain what each step asks for:

- **Library folder and agent.** `~/Avanzel` unless they pick another with **Change…**. A folder that
  already holds notes (an Obsidian vault, say) is kept as it is; Avanzel adds its shelves beside
  them.
- **Set me up** downloads the speech models, 673 MB together. They can type meanwhile.
- **Microphone.** macOS asks at the first spoken thought. Avanzel listens only while its capsule is
  on screen.
- **The first thought.** They press ⌥Space, speak, press it again, and watch it filed. If another
  app holds ⌥Space (Alfred, Raycast, ChatGPT and Superwhisper do by default), setup offers two free
  shortcuts.
- **The first question**, answered from what was just filed.
- **Screen Recording**, for capturing the screen with a comment. macOS applies it only after
  Avanzel is quit and reopened.

Setup files that first thought with the agent's own model, at its provider: the private model is
turned on in the next step. If they chose fully on this Mac or their own server, have them say
something harmless here, such as "Remember to buy milk".

Done when setup has closed and Avanzel's icon is in the menu bar.

## 6. Turn on the private model

Only for the second and third choices of step 2. Skip it for the default.

Open the menu bar icon → Settings → Agents → **Private model**, and turn on **Use a private
model**.

- **Fully on this Mac**: on the row "Qwen3.5-4B on this Mac", press **Download** (2.7 GB; the
  window can be closed meanwhile), then **Use**. Under **Agent**, pick the agent that drives it.
  The model starts when a note is filed and stops after ten idle minutes.
- **Their own server**: choose **Your own server**, then set **Server speaks**, **Address** (a
  server that isn't on this Mac needs https), **Model**, **Context size** (65,536 tokens is the safe
  choice, 32,768 the least) and **Key**. The key is pasted from the clipboard with **Paste** and
  kept in the Keychain; never ask them to tell it to you.

For someone who wants nothing to leave the Mac, also say:

- "Let your other agents use this library" (Settings → Agents) stays off. What a connected agent
  reads goes to that agent's provider.
- A screen captured with a comment goes to the librarian's model too, which is now the private one.

Done when a new thought is filed with the private model: have them press ⌥Space, say one, and see
the filing card name the pages it touched.

## 7. Teach it by doing

Have them do each of these once, one at a time, and wait for each to work before the next. Say what
it is for in a sentence; skip the ones they don't care about.

| Try this | What it does |
|---|---|
| ⌥Space, speak, ⌥Space | Files a spoken thought. The capsule shows the pages it touched, with Undo and Open |
| ⌥⇧Space | Types a thought |
| ⌥⇧A | Asks the library. The answer links to the pages it used, and **Save as a page** keeps it |
| ⌥⇧Z | Undoes the last filing, from any app |
| ⌥⇧S | Captures the screen with a comment on why it matters |
| Tap Right Option | Dictates into the app that has focus, at the cursor |
| Menu bar → *Take notes on a call…* | Turns both sides of a call into text on the Mac, keeps no audio, and files a meeting page with the decisions and a task for each person. It asks first, since in many places everyone on a call must agree |

Then show them where the rest lives, in the menu bar panel and its Settings:

- **Library** in the panel: their pages, and the questions the librarian has for them.
- **The evening review**, at 21:00: files whatever still waits in the inbox and writes a summary.
  Settings → Reviews changes its time or turns it off.
- **Dictionary**, Settings → Voice: names and terms the speech model keeps mishearing, one per
  line. Add theirs now, starting with the names of people they talk to.
- **Speech model**, Settings → Voice: Parakeet v3 hears 25 European languages; v2 is English only.
- **Your shelves**, Settings → General: shelves of their own, such as `projects/`.
- **Learn this library**: for someone who brought an Obsidian vault, studies it folder by folder.

Done when they have filed a thought, asked a question and undone a filing by themselves.

## 8. Offer to become part of it

Last, and only if they want it: you, and their other agents, can use the library as memory, reading
what they decided and leaving notes for the librarian. Say first what it means: while it is on,
whatever a connected agent reads goes to that agent's provider, unfiled thoughts and call notes
included. Someone who chose fully on this Mac in step 2 will mostly want it off.

If they say yes: Settings → Agents → "Let your other agents use this library", then the row for
each agent (**Add to Claude Code** does it in one press), then **Copy instructions**, pasted into
that agent's own instructions file.

## When something goes wrong

- **The agent fails or hangs.** Run it once on its own (`claude -p hi`). Usually it is signed out,
  or its default model is unavailable; Settings → Agents sets another model for it.
- **A shortcut does nothing.** Another app holds it. Settings → General offers free ones.
- **The model on this Mac didn't start in time.** The Mac has too little memory free. Close heavy
  apps, or use the default or their own server.
- **A filing went wrong.** ⌥⇧Z, or `git -C ~/Avanzel log` and `git revert`.

The full guides, for whatever this file doesn't cover:
[the Mac app](https://github.com/Spar9a/Avanzel/blob/main/docs/user/mac-app.md),
[shortcuts](https://github.com/Spar9a/Avanzel/blob/main/docs/user/keybindings.md),
[voice](https://github.com/Spar9a/Avanzel/blob/main/docs/user/voice.md),
[agents](https://github.com/Spar9a/Avanzel/blob/main/docs/user/agents.md),
[the library](https://github.com/Spar9a/Avanzel/blob/main/docs/user/library.md),
[other agents and MCP](https://github.com/Spar9a/Avanzel/blob/main/docs/user/agents-and-mcp.md),
[troubleshooting](https://github.com/Spar9a/Avanzel/blob/main/docs/user/troubleshooting.md).
