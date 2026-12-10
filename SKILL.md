---
name: claim-check
description: Counts how many checkable claims in a repository's notes for agents (CLAUDE.md, AGENTS.md, the README, the docs) are false against its code, and lists each false one with its place, what the note says and what the code says. Ends with one line, "N of M checkable claims false". Use when the user asks to check, audit or verify their agent notes or docs against the code, or types /claim-check. It starts paid agent calls, so run it only when asked.
---

# claim-check

The tool is a script. It does the judging in a clean room, a copy of the code with every note taken out, so that the notes cannot steer the agent that checks them. You have read this repository's notes, so you are not that agent: your part is to run the script, show what it prints, and then help with what it found.

## Run it

From inside the user's repository:

```bash
node "${CLAUDE_SKILL_DIR}/scripts/claim-check.mjs" [<note>...] [--all] [--limit <n>] [--ref <ref>] [--model <model>] [--dry-run]
```

- With no note named, it reads the agent files first, then the README and the docs, and stops at 8 agent calls. Pass the notes the user names, or `--all` when they ask for everything.
- `--dry-run` shows what a run would read and how many agent calls it would make, and costs nothing. Use it first when the user asks for `--all` or names many notes, and tell them the number of calls before you start.
- It reads the last commit, not the working folder. When the user wants uncommitted notes checked, tell them to commit first.
- A run takes some minutes and each agent call spends the user's Claude usage. Run it in the background or with a long timeout, and do not start a second run to "make sure".
- Progress goes to standard error; the report goes to standard output.

## Show the report

Show the report as the script printed it, whole, in a code block, with its last line. Do not reword it, shorten it, soften it, or add a verdict of your own to its count.

When it stops with a message instead of a report (Claude Code too old, not signed in), show that message. It says what to do.

## Then help

Offer to go through the false claims one by one. For each one the user picks:

1. Open the note at the place given and the code at the evidence given.
2. Say what you see. When the code does not support the finding, say plainly that the tool was wrong on this one, and leave the note alone.
3. When the finding holds, propose the smallest change: correct the line, or delete it when the code already says the same thing.
4. Change a note only on the user's word.

The notes went false because the code moved on, not because someone wrote them badly. Keep that tone.
