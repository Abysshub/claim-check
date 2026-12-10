# claim-check

Your coding agent believes every line of the notes you keep for it. How many of those lines are still true?

`claim-check` reads the notes in your repository (`CLAUDE.md`, `AGENTS.md`, the README, the docs), tests each claim they make against the code, and ends with one line:

```
7 of 58 checkable claims false
```

Above that line it shows each false claim with its place, as two sentences side by side: what the note says, and what the code says.

```
CLAUDE.md:14
  The note says:  The API server listens on port 4000.
  The code says:  The server reads `PORT` and falls back to 3000.
  See:            src/server.ts:12

README.md:31
  The note says:  npm run serve
  The code says:  No `serve` script exists; `dev` starts the app.
  See:            package.json:7
```

It is a Claude Code skill around a plain Node script with no dependencies. It reads one commit, changes nothing, and runs on your own Claude Code login.

## Run it

You need git, Node 20 or newer, and a recent Claude Code that is signed in.

```bash
git clone https://github.com/Abysshub/claim-check ~/.claude/skills/claim-check
```

Then, in Claude Code, inside your repository:

```
/claim-check
```

Or run the script yourself:

```bash
cd your-repo
node ~/.claude/skills/claim-check/scripts/claim-check.mjs
```

A run takes from under a minute to a few minutes. It reads your last commit, so commit the notes you want checked.

In the lines below, `claim-check` stands for that `node` command.

| | |
|---|---|
| `claim-check CLAUDE.md docs/setup.md` | Read only the notes you name, in full. |
| `--all` | Read every note, with no cap. |
| `--limit <n>` | The most agent calls in one run. The default is 8. |
| `--dry-run` | Show what a run would read and how many agent calls it would make. It costs nothing. |
| `--ref <ref>` | Read another commit than `HEAD`. |
| `--model <model>` | The model that judges. The default is `opus`. |
| `--md <file>`, `--json <file>` | Save the report with every claim it judged, the true ones too. |

## How it works

1. **It reads one commit**, never your working folder, so that two runs judge the same thing.
2. **It cuts each note into statements**: a sentence, a table row, a line of a shell block. The script does the cutting, not the model, so every statement has an exact place and exact words, and the count is the length of a real list.
3. **It builds a clean room**: a copy of the code with every note taken out. This is the point of the tool. The notes under test cannot steer the agent that tests them, so the agent learns what is true from the code alone.
4. **A read-only agent answers for every statement**: true, false, unsure, or no claim. The agent is Claude Code with no `CLAUDE.md`, no memory, no skills, no hooks and no MCP servers. It has Read, Grep and Glob, and it cannot leave the room. Each true or false comes with the file and line that shows it.
5. **The script throws away any verdict whose evidence it cannot open.** A statement with no answer is asked again, and then reported as unanswered. Nothing is guessed.

A *checkable claim* is a statement that the code can confirm or deny: a path, a command, a version, a port, which part calls which. Advice, reasons and plans are not claims, so the count leaves them out.

## What it reads

It reads first the notes an agent reads on every task: `CLAUDE.md`, `AGENTS.md`, `GEMINI.md`, and the rules for Cursor, Copilot and the like. Then it reads the root's other notes, starting with the README. Then come skills and commands, which an agent opens only for one kind of task, and then the rest, nearest the root first.

A run stops at 8 agent calls, so it stays cheap. One call holds up to 8 KB of notes: a long note takes several calls, and short notes share one. The report names every note it left unread, so nobody takes the count for the whole repository.

It never reads changelogs, licences, a code of conduct, test fixtures, or notes inside vendored code.

## What is measured, and what is not

Read this before you trust the number.

- **Measured: how many known false claims it finds.** A hand audit of one private repository had marked 18 claims in its notes as false. The tool marked 15 of them false in each of two runs. We read the code again for the ones it left. On two, the hand audit was wrong and the tool was right. One is a matter of reading. One was a plain miss, in one of the two runs.
- **Measured: how far two runs agree.** Two runs on one commit judged 759 statements each. Both settled 352 of them as true or false, and gave the same verdict on 342 (97%). Another 77 were settled by one run only, because the other was unsure or saw no claim there. So the verdicts hold from run to run, and the count moves a little: 70 of 392 in one run, 72 of 389 in the other.
- **Not measured: how often it calls a true claim false.** We checked eight of its other false marks by hand, in three repositories, and all eight held, but eight is not a measurement. It will be wrong sometimes. So take each false mark as a lead, not a ruling, and open the code line before you change a note.
- **The number belongs to the model.** These figures are for `opus`, the default, which was `claude-opus-5-5` when we ran them. Another model gives other numbers, and we have not measured a smaller one.
- **The count depends on the cut.** One sentence is one claim, even when it holds two facts. It is false when any part of it is false.
- **It sees one commit of one repository.** A note about another branch, another repository or a running system can look false when it is true. The tool tells the agent to answer "unsure" there, and the agent does not always do so.

## What it costs

Each agent call spends your Claude usage. In our runs one call cost from about $0.15, on a small repository, to about $0.50, on a large one, at API prices. So a default run of 8 calls costs about $1 to $4. The report ends with what the run spent: its calls, its time and its cost.

## What leaves your machine

The agent reads your code through your own Claude Code, so the code it reads goes to Anthropic as in any Claude Code session. Nothing else leaves. The tool writes nothing to your repository, and it removes the clean room when the run ends.

## Check the checker

```bash
npm test
```

The tests run the whole tool with a fake agent, so they are free. To see how stable the verdicts are on your own repository, run it twice with `--json` and compare:

```bash
claim-check --json first.json
claim-check --json second.json
claim-check compare first.json second.json
```

## Licence

MIT.

---

We build Abyss with zero employees. You build a tool, and Abyss makes it one that people, agents and workflows can run: [abysshub.com](https://abysshub.com/?utm_source=github&utm_medium=referral&utm_campaign=2026-12-report-1).
