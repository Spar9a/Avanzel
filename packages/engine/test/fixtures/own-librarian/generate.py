"""Writes cases.json: what the Python librarian prototype does with a few invented libraries, for the TypeScript port to match.

    uv run --project <the prototype's folder, training/librarian> python packages/engine/test/fixtures/own-librarian/generate.py

The tuned model learned the exact text of the prototype's prompts, so the port must send the same bytes. Each case is a small
invented library, a capture and the file task's prompt. The prototype files it with `chat` replaced by fixed replies, and the
fixture keeps every chat call (its messages, its settings and the reply given), the candidate pages, the reply line or the
error, and every file the filing changed. own-librarian.test.ts files the same capture with the same replies and asserts the
same calls and the same files, byte for byte.

One change to the prototype is made here, and the port makes it too: `update_page` matched the page's title with `(^# .*\\n)`
under DOTALL, which runs to the last line of the page, so a new summary went to the end of the page (and on a page without a
final newline it replaced the last line). The title is now one line, and the summary goes between it and the first section,
as the function's comment says.

The port differs from the prototype in one more thing, which no case here shows: a new summary never replaces text the model was
not shown, past the 700 characters of a summary it sees or on a page it took for a new one. own-librarian.test.ts tests it.
"""

from __future__ import annotations

import contextlib
import inspect
import io
import json
import os
import re
import sys
import tempfile
import threading
from pathlib import Path
from typing import Any

from librarian import calls, decision, harness, write
from librarian.teacher import Reply

HERE = Path(__file__).resolve().parent
ENGINE = HERE.parents[2]
FILE_PROMPT = (ENGINE / "templates" / "prompts" / "file.md").read_text()
AGENTS_TEMPLATE = (ENGINE / "templates" / "AGENTS.md").read_text()


def fix_summary() -> None:
    source = inspect.getsource(harness.update_page)
    buggy, fixed = r'r"(^# .*\n)', r'r"(^# [^\n]*\n)'
    if source.count(buggy) != 1:
        raise SystemExit("update_page no longer has the title pattern this script fixes: read it again.")
    exec(compile(source.replace(buggy, fixed), harness.__file__, "exec"), harness.__dict__)


def prompt(capture_rel: str, capture_id: str, now: str) -> str:
    """The file task's prompt as the engine renders it for a capture with no extra notes."""
    return (FILE_PROMPT.replace("${capture_path}", capture_rel).replace("${capture_id}", capture_id)
            .replace("${today}", now[:10]).replace("${now}", now).replace("${notes}", ""))


def page(title: str, shelf: str, body: str, status: str | None = None, tags: str = "", aliases: str = "") -> str:
    head = ["---", f"title: {title}", f"shelf: {shelf}", *([f"status: {status}"] if status else []),
            "created: 2026-11-02", "updated: 2026-11-20", f"tags: [{tags}]", f"aliases: [{aliases}]", "---"]
    return "\n".join(head) + "\n" + body


def capture(capture_id: str, source: str, created: str, text: str, **fields: str) -> str:
    head = ["---", f"id: {capture_id}", "type: capture", f"source: {source}", f"created: {created}",
            *[f"{key}: {value}" for key, value in fields.items()], "---"]
    return "\n".join(head) + "\n\n" + text + "\n"


OWN_SHELVES = "| Path | Holds |\n|---|---|\n| `recipes/` | Dishes the owner cooks or wants to try, with notes on what worked |"


def home() -> dict[str, str]:
    """An English library with a Russian page, an own shelf, a hidden page, a page in CRLF, one with no front matter, one
    with no final newline and one with a block Avanzel keeps itself: more than ten pages, so the search has to choose."""
    agents = AGENTS_TEMPLATE.replace("None yet. The owner adds them in Avanzel's Settings.", OWN_SHELVES)
    assert agents != AGENTS_TEMPLATE
    return {
        "AGENTS.md": agents,
        "index.md": "# Index\n\n## Goals\n- [[learn-spanish]] — Learn Spanish (active)\n- [[run-a-half-marathon]] — Run a half marathon (active)\n\n"
                    "## Ideas\n- [[balcony-greenhouse]] — Balcony greenhouse (seed)\n- [[home-server]] — Home server (exploring)\n\n"
                    "## Memories\n- [[den-rozhdeniya-mamy]] — День рождения мамы\n- [[first-marathon-attempt]] — First marathon attempt\n- [[trip-to-lisbon]] — Trip to Lisbon\n\n"
                    "## People\n- [[tom-becker]] — Tom Becker\n- [[maria-lopez]] — Maria Lopez\n\n"
                    "## Topics\n- [[coffee]] — Coffee\n- [[sleep]] — Sleep\n- [[strength-training]] — Strength training\n\n"
                    "## Recipes\n- [[lentil-soup]] — Lentil soup\n- [[sourdough-bread]] — Sourdough bread\n",
        "log.md": "# Log\n\n- 2026-12-01 09:00 | file | [[2026-12-01-090000-sourdough]] → [[sourdough-bread]]\n",
        "goals/run-a-half-marathon.md": page(
            "Run a half marathon", "goals",
            "# Run a half marathon\n\nTrain for the city half marathon in April. Three runs a week, with the long run on Sundays.\n\n"
            "## Next steps\n- [ ] Buy new running shoes\n- [ ] Register for the race\n\n"
            "## Log\n- 2026-11-02 — Set the goal after the autumn 10k ([[2026-11-02-081500-half-marathon]])\n\n"
            "<!-- avanzel:project -->\n## In this project\n- [[strength-training]]\n<!-- /avanzel:project -->\n",
            status="active", tags="health, running", aliases="half marathon"),
        "goals/learn-spanish.md": page(
            "Learn Spanish", "goals", "# Learn Spanish\n\nReach B1 Spanish by summer with a lesson every week.\n\n## Log\n- 2026-11-05 — Started lessons ([[2026-11-05-190000-spanish]])\n",
            status="active", tags="languages"),
        "ideas/balcony-greenhouse.md": page(
            "Balcony greenhouse", "ideas",
            "# Balcony greenhouse\n\nA small glass greenhouse on the balcony for herbs and tomatoes.\n\n## Next steps\n- [ ] Measure the balcony\n\n"
            "## Log\n- 2026-11-10 — The idea came up ([[2026-11-10-120000-greenhouse]])\n\n## Related\n- [[tom-becker]]",
            status="seed", tags="garden"),
        "ideas/home-server.md": page(
            "Home server", "ideas", "# Home server\n\nRun a small home server for backups and photo sync.\n\n## Log\n- 2026-11-12 — Bought a used mini PC ([[2026-11-12-200000-mini-pc]])\n",
            status="exploring", tags="tech"),
        "ideas/.draft.md": "---\ntitle: Draft\n---\n# Draft\n\nHalf an idea about a podcast.\n",
        "problems/noisy-neighbours.md": page(
            "Noisy neighbours", "problems", "# Noisy neighbours\n\nThe flat upstairs is loud after midnight.\n\n## Log\n- 2026-11-15 — Third loud night ([[2026-11-15-010000-noise]])\n",
            status="open"),
        "memories/first-marathon-attempt.md": page(
            "First marathon attempt", "memories",
            "# First marathon attempt\n\nTried a marathon in 2019 and stopped at 30 km with a sore knee.\n\n## Log\n- 2026-11-02 — Remembered it ([[2026-11-02-081500-half-marathon]])\n",
            tags="running").replace("\n", "\r\n"),
        "memories/trip-to-lisbon.md": page(
            "Trip to Lisbon", "memories", "# Trip to Lisbon\n\nA week in Lisbon in May: trams, tiles and the ocean.\n", tags="travel"),
        "memories/den-rozhdeniya-mamy.md": page(
            "День рождения мамы", "memories", "# День рождения мамы\n\nМама празднует в марте; любит тюльпаны и кофе с корицей.\n", tags="family"),
        "people/tom-becker.md": page(
            "Tom Becker", "people", "# Tom Becker\n\nOld friend from university; runs with the owner on Sundays.\n", tags="friends", aliases="Tommy"),
        "people/maria-lopez.md": page(
            "Maria Lopez", "people", "# Maria Lopez\n\nColleague at the studio; organises the team trips and the tickets.\n", aliases="Maria, Мария"),
        "topics/strength-training.md": "# Strength training\n\nSquats and deadlifts twice a week help the knees on long runs.\n",
        "topics/sleep.md": page("Sleep", "topics", "# Sleep\n\nEight hours, no screens after eleven.\n", tags="health"),
        "topics/coffee.md": page("Coffee", "topics", "# Coffee\n\nTwo cups before noon, none after.\n"),
        "recipes/sourdough-bread.md": page("Sourdough bread", "recipes", "# Sourdough bread\n\nStarter fed twice a day; bake at 250 degrees.\n"),
        "recipes/lentil-soup.md": page("Lentil soup", "recipes", "# Lentil soup\n\nRed lentils, cumin and lemon.\n"),
    }


def bare() -> dict[str, str]:
    """The same library with no AGENTS.md and no index.md: the shelves come from the folders alone."""
    files = home()
    del files["AGENTS.md"], files["index.md"]
    return files


LIBRARIES = {"home": home, "bare": bare}


def long_call() -> str:
    lines = []
    for number in range(1, 121):
        speaker = "Them" if number % 2 else "You"
        lines.append(f"{speaker}: Point {number} about the studio move, the shared calendar and the budget for the spring trip, said slowly.")
    lines[9] = "Them: This is Tom. I will send the draft of the floor plan by Friday."
    lines[69] = "Them: Maria Lopez here, I can book the train tickets for the trip."
    lines[99] = "You: Then we agree to move the studio in March, and I tell the landlord next week."
    return "\n".join(lines)


SHORT_RU_CALL = ("Они: Добрый день, это мастер по ремонту. Что у вас с краном?\n"
                 "Вы: Он протекает уже неделю, на кухне.\n"
                 "Они: Я приду в четверг утром и всё посмотрю.\n"
                 "Вы: Хорошо, а смеситель мне купить заранее?\n"
                 "Они: Да, купите новый до четверга.")

AGENT_NOTE = ("Chose SQLite 3.47 over LevelDB for the photo sync cache on the home server.\n\n"
              "- Writes: 12,000 rows/s in WAL mode on the test box.\n"
              "- LevelDB was rejected: no SQL, and compaction stalls of 2 s.\n\n"
              "Next: move the cache file to the SSD.")


def reply(value: Any) -> str:
    return json.dumps(value, ensure_ascii=False)


CASES: list[dict[str, Any]] = [
    {
        "name": "an English thought that updates three pages, with replies in a think block and a code fence",
        "library": "home",
        "id": "2026-12-24-101500-bought-the-running-shoes-today",
        "capture": lambda cid: capture(cid, "text", "2026-12-24T10:15:00+04:00",
                                       "Bought the running shoes today, 120 euros at the outlet. Also want to try growing tomatoes in the\n"
                                       "balcony greenhouse next spring, maybe ask Tommy for seeds."),
        "now": "2026-12-24 10:20",
        "replies": {
            "decision": '<think>shoes, greenhouse, Tom</think>{"lang": "en", "update": ["goals/run-a-half-marathon.md", "ideas/balcony-greenhouse.md", "people/tom-becker.md"], "create": []}',
            "goals/run-a-half-marathon.md": reply({"log": "Bought the running shoes for 120 euros at the outlet.", "summary": "Train for the city half marathon in April. Three runs a week, with the long run on Sundays. The new running shoes are bought.", "status": None, "steps_add": [], "steps_done": ["Buy new running shoes"]}),
            "ideas/balcony-greenhouse.md": "```json\n" + reply({"log": "Wants to grow tomatoes in the greenhouse next spring.", "summary": None, "status": "exploring", "steps_add": ["Ask Tommy for tomato seeds"], "steps_done": []}) + "\n```",
            "people/tom-becker.md": reply({"log": "The owner may ask Tommy for tomato seeds.", "summary": None, "status": "friend", "steps_add": [], "steps_done": []}),
        },
    },
    {
        "name": "a Russian thought in a library with no AGENTS.md or index.md: a new page named from its title, a number from nowhere",
        "library": "bare",
        "id": "2026-12-24-111000-nado-razobratsya-s-krasnom",
        "capture": lambda cid: capture(cid, "text", "2026-12-24T11:10:00+04:00",
                                       "Надо разобраться с протекающим краном на кухне, мастер придёт в четверг. И напомнить Марии про двадцать пять евро за билеты."),
        "now": "2026-12-24 11:12",
        "replies": {
            "decision": reply({"lang": "ru", "update": ["people/maria-lopez.md"], "create": ["problems"]}),
            "people/maria-lopez.md": reply({"log": "Напомнить Марии про 7 евро за билеты.", "summary": "Коллега из студии; в 2025 году организует поездки команды.", "status": None, "steps_add": ["Напомнить про 25 евро за билеты"], "steps_done": []}),
            "new:problems": reply({"title": "Протекающий кран на кухне", "slug": "Протекающий-кран", "log": "Кран на кухне протекает, мастер придёт в четверг.", "summary": "На кухне протекает кран. Мастер придёт в четверг.", "status": "open", "steps_add": ["Встретить мастера в четверг"], "steps_done": []}),
        },
    },
    {
        "name": "a note from an agent, written days before it is filed, with fields that name its page",
        "library": "home",
        "id": "2026-12-20-180000-picked-sqlite-for-the-sync-cache",
        "capture": lambda cid: capture(cid, "agent", "2026-12-20T18:00:00+04:00", AGENT_NOTE, agent="Codex", title="Picked SQLite for the sync cache",
                                       shelf="memories", project='"[[home-server]]"', related='["[[home-server]]"]'),
        "now": "2026-12-24 21:00",
        "replies": {
            "decision": reply({"lang": "en", "update": ["ideas/home-server.md"], "create": ["memories"]}),
            "ideas/home-server.md": reply({"log": "Codex chose SQLite 3.47 over LevelDB for the photo sync cache (12,000 rows/s in WAL mode).", "summary": None, "status": "doing", "steps_add": ["Move the cache file to the SSD"], "steps_done": []}),
            "new:memories": reply({"title": "SQLite for the sync cache", "slug": "sqlite-for-the-sync-cache", "log": "Chose SQLite over LevelDB for the photo sync cache.", "summary": "The photo sync cache on the home server uses SQLite 3.47 in WAL mode. LevelDB was rejected for its lack of SQL and its 2 s compaction stalls.", "status": None, "steps_add": [], "steps_done": []}),
        },
    },
    {
        "name": "an English call in two parts and a merge, naming one person by first name and one by full name",
        "library": "home",
        "id": "2026-12-23-150000-weekly-sync",
        "capture": lambda cid: capture(cid, "call", "2026-12-23T15:00:00+04:00", long_call(), app="FaceTime", title="Weekly sync", seconds="1800"),
        "now": "2026-12-24 21:00",
        "replies": {
            "part1": reply({"title": "Studio move", "summary": "Tom will send the floor plan.", "decisions": [], "todos": [{"owner": "Tom", "task": "Send the draft of the floor plan", "due": "Friday"}], "people": ["Tom"]}),
            "part2": reply({"title": "Studio move and trip", "summary": "Maria books tickets; the move is in March.", "decisions": ["Move the studio in March"], "todos": [{"owner": "Maria Lopez", "task": "Book the train tickets", "due": None}], "people": ["Maria Lopez"]}),
            "merge": reply({"title": "Weekly sync: studio move", "summary": "The team agreed to move the studio in March. Tom sends the floor plan and Maria Lopez books the train tickets.", "decisions": ["Move the studio in March"], "todos": [{"owner": "Tom", "task": "Send the draft of the floor plan", "due": "Friday"}, {"owner": "Maria Lopez", "task": "Book the train tickets", "due": None}, {"owner": "You", "task": "Tell the landlord", "due": "next week"}]}),
        },
    },
    {
        "name": "a short Russian call in one part, with no title and nobody the library knows",
        "library": "home",
        "id": "2026-12-22-093000-dobryy-den",
        "capture": lambda cid: capture(cid, "call-speaker", "2026-12-22T09:30:00+04:00", SHORT_RU_CALL, app="Telegram"),
        "now": "2026-12-24 21:00",
        "replies": {
            "part1": reply({"title": "", "summary": "Мастер придёт в четверг чинить кран.", "decisions": ["Ремонт крана в четверг"], "todos": [{"owner": "Unknown", "task": "Купить новый смеситель", "due": "до четверга"}], "people": ["мастер"]}),
        },
    },
    {
        "name": "a decision with nothing usable falls back to a new memory, whose name is a page that exists (in CRLF)",
        "library": "home",
        "id": "2026-12-24-120000-my-knee-still-hurts",
        "capture": lambda cid: capture(cid, "text", "2026-12-24T12:00:00+04:00", "My knee still hurts after Sunday, the same one as in 2019."),
        "now": "2026-12-24 12:01",
        "replies": {
            "decision": reply({"lang": "en", "update": ["goals/not-offered.md"], "create": ["nonexistent"]}),
            "new:memories": reply({"title": "First marathon attempt", "slug": "first-marathon-attempt", "log": "The knee hurts again after the Sunday run, as in 2019.", "summary": "Tried a marathon in 2019 and stopped at 30 km with a sore knee. The same knee hurt again in December 2026.", "status": None, "steps_add": ["See a physio about the knee"], "steps_done": []}),
        },
    },
    {
        "name": "one page's words come back without a log, so only the other page is written",
        "library": "home",
        "id": "2026-12-24-130000-did-squats-and-deadlifts",
        "capture": lambda cid: capture(cid, "text", "2026-12-24T13:00:00+04:00", "Did squats and deadlifts today, and fed the sourdough starter."),
        "now": "2026-12-24 13:05",
        "replies": {
            "decision": reply({"lang": "en", "update": ["topics/strength-training.md", "recipes/sourdough-bread.md"], "create": []}),
            "topics/strength-training.md": reply({"log": "Did squats and deadlifts.", "summary": None, "status": None, "steps_add": [], "steps_done": []}),
            "recipes/sourdough-bread.md": reply({"summary": "Fed."}),
        },
    },
    {
        "name": "the model writes nothing usable, and nothing is written",
        "library": "home",
        "id": "2026-12-24-140000-testing-one-two-three",
        "capture": lambda cid: capture(cid, "text", "2026-12-24T14:00:00+04:00", "Testing one two three."),
        "now": "2026-12-24 14:00",
        "replies": {
            "decision": reply({"lang": "en", "update": ["topics/coffee.md"], "create": []}),
            "topics/coffee.md": "I can't help with that.",
        },
    },
]


def reply_key(messages: list[dict[str, str]]) -> str:
    system, user = messages[0]["content"], messages[-1]["content"]
    if system == decision.SYSTEM:
        return "decision"
    if system == write.SYSTEM:
        if "The page:\n" in user:
            return user.split("The page:\n", 1)[1].split(" |", 1)[0]
        return "new:" + re.search(r"A new page on the shelf: (\S+)", user).group(1)
    if system in calls.RULES.values():
        return "part" + re.search(r"(?:part|часть) (\d+)", user).group(1)
    if system in calls.MERGE.values():
        return "merge"
    raise AssertionError(f"a call this script does not know: {system[:80]!r}")


def files_of(root: Path) -> dict[str, str]:
    return {path.relative_to(root).as_posix(): path.read_bytes().decode("utf-8") for path in sorted(root.rglob("*")) if path.is_file()}


def run(case: dict[str, Any]) -> dict[str, Any]:
    capture_rel = f"inbox/{case['id']}.md"
    captured = case["capture"](case["id"])
    files = {**LIBRARIES[case["library"]](), capture_rel: captured}
    calls_made: list[dict[str, Any]] = []
    shown: list[list[str]] = []
    lock = threading.Lock()

    def fake_chat(model: Any, messages: list[dict[str, str]], *, temperature: float = 0.7, max_tokens: int = 4096,
                  schema: Any = None, json_mode: bool = False, **_: Any) -> Reply:
        key = reply_key(messages)
        text = case["replies"][key]
        with lock:
            calls_made.append({"messages": messages, "temperature": temperature, "max_tokens": max_tokens, "json_mode": json_mode, "reply": text})
        return Reply(text, 0, 0, 0.0)

    original = harness.candidates

    def recording(pages: Any, text: str, k: int, fields: Any = None) -> Any:
        found = original(pages, text, k, fields)
        shown.append([page["path"] for page in found])
        return found

    harness.chat = calls.chat = fake_chat
    harness.candidates = recording
    asked = prompt(capture_rel, case["id"], case["now"])
    with tempfile.TemporaryDirectory() as folder:
        root = Path(folder).resolve() / "library"
        for rel, text in files.items():
            (root / rel).parent.mkdir(parents=True, exist_ok=True)
            (root / rel).write_bytes(text.encode("utf-8"))
        before = files_of(root)
        assert before == files
        out, error, cwd, argv = io.StringIO(), None, os.getcwd(), sys.argv
        os.chdir(root)
        sys.argv = ["librarian.harness", asked]
        try:
            with contextlib.redirect_stdout(out):
                harness.main()
        except SystemExit as stop:
            error = str(stop.code)
        finally:
            os.chdir(cwd)
            sys.argv = argv
            harness.candidates = original
        after = files_of(root)
    unused = sorted(set(case["replies"]) - {reply_key(call["messages"]) for call in calls_made})
    if unused:
        raise SystemExit(f"{case['name']}: replies never asked for: {unused}")
    return {
        "name": case["name"],
        "library": case["library"],
        "capture": {"path": capture_rel, "text": captured},
        "prompt": asked,
        "candidates": shown[0] if shown else None,
        "calls": sorted(calls_made, key=lambda call: json.dumps(call["messages"], ensure_ascii=False)),
        "output": out.getvalue().strip(),
        "error": error,
        "changed": {rel: text for rel, text in after.items() if before.get(rel) != text},
        "removed": sorted(set(before) - set(after)),
    }


def main() -> None:
    fix_summary()
    cases = [run(case) for case in CASES]
    fixture = {"libraries": {name: made() for name, made in LIBRARIES.items()}, "cases": cases}
    (HERE / "cases.json").write_text(json.dumps(fixture, ensure_ascii=False, indent=1) + "\n")
    for case in cases:
        print(f"{case['name']}: {len(case['calls'])} calls, {len(case['changed'])} files changed" + (f", error: {case['error']}" if case["error"] else ""))


if __name__ == "__main__":
    main()
