import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";

import { Stop } from "../scripts/agent.mjs";
import { asked, commit, git, judging, NOTES, notesOf, pathsOf, repository, run, SMALL, TRUTH } from "./helpers.mjs";

describe("a run", () => {
  it("shows each false claim with its place, what the note says and what the code says, and ends with the one line", async () => {
    const { code, report, prose, last } = await run(repository(), []);
    assert.equal(code, 0);
    assert.match(report, /2 places where the note and the code disagree:/);
    assert.match(report, /\nCLAUDE\.md:3\n {2}The note says: {2}The app listens on port 4000\.\n {2}The code says: {2}The app listens on port 3000\.\n {2}See: {12}src\/app\.ts:1\n/);
    assert.match(report, /\nREADME\.md:5\n {2}The note says: {2}npm run serve\n {2}The code says: {2}No `serve` script exists; `dev` starts the app\.\n {2}See: {12}package\.json:2\n/);
    assert.match(prose, /Before you change a note, open the code line beside it\. Each verdict is one model's reading of your code, and it can be wrong\. Where it is right, the note was most likely true on the day it was written\./);
    assert.match(report, /5 make a claim the code can settle: 3 true, 2 false\./);
    assert.match(report, /Not counted: 1 that the code alone could not settle\./);
    assert.match(prose, /This run: 1 agent call, \d+ s\. On an API key that usage costs about \$0\.25\. On a subscription it counts against your usage limits, with no extra charge\./);
    assert.equal(last, "2 of 5 checkable claims false");
  });

  it("gives the agent a room that holds the code and no note or link, and tells it which notes and links were taken out", async () => {
    const seen = [];
    await run(repository(), [], judging(TRUTH, seen));
    const walk = (dir, prefix = "") => readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(join(dir, e.name), `${prefix}${e.name}/`) : [`${prefix}${e.name}`]));
    const rooms = new Set(seen.map((s) => s.room));
    assert.equal(rooms.size, 1);
    assert.equal(existsSync([...rooms][0]), false, "the room is removed after the run");
    const { prompt } = seen[0];
    for (const gone of [...Object.keys(NOTES), "outside"]) assert.ok(prompt.includes(`- ${gone}\n`), `${gone} is listed as taken out`);
    let files;
    await run(repository(), ["CLAUDE.md"], async (job) => {
      files = walk(job.room).sort();
      return judging(TRUTH)(job);
    });
    assert.deepEqual(files, [".cursor/hook.sh", "package.json", "src/app.ts"]);
  });

  it("reads the last commit, never the working folder, and says so when the folder has changes", async () => {
    const dir = repository();
    writeFileSync(join(dir, "CLAUDE.md"), "The app listens on port 3000.\n");
    writeFileSync(join(dir, "NEW.md"), "An uncommitted note about port 4000.\n");
    const seen = [];
    const { report, last } = await run(dir, [], judging(TRUTH, seen));
    assert.equal(seen.some((s) => pathsOf(s.prompt).includes("NEW.md")), false);
    assert.match(report, /It read the last commit\. Your uncommitted changes are not in it\./);
    assert.equal(last, "2 of 5 checkable claims false");
  });

  it("reads the agent files and rules first, then the root's notes, then skills, then the rest nearest first, and never a changelog", async () => {
    const seen = [];
    const extra = { "pkg/AGENTS.md": "Use `src/app.ts`.\n", ".claude/skills/ship/SKILL.md": "Run `npm test`.\n", "GUIDE.md": "Start at `src/app.ts`.\n", "LICENSE.md": "Free.\n", "vendor/lib/README.md": "Theirs.\n" };
    const { prose } = await run(repository(extra), ["--jobs", "1", "--limit", "20"], judging(TRUTH, seen));
    const order = ["CLAUDE.md", "AGENTS.md", "pkg/AGENTS.md", ".cursor/rules/app.mdc", "README.md", "GUIDE.md", ".claude/skills/ship/SKILL.md", "docs/guide.md", "docs/deep/queue.md"];
    assert.deepEqual(seen.flatMap((s) => pathsOf(s.prompt)), order);
    assert.ok(prose.includes(`Read 9 notes: ${order.join(", ")} `));
  });

  it("packs short notes into one agent call, so a one-line note never costs a call of its own", async () => {
    const seen = [];
    const { logs, last } = await run(repository(), [], judging(TRUTH, seen));
    assert.equal(seen.length, 1);
    assert.deepEqual(pathsOf(seen[0].prompt), ["CLAUDE.md", "AGENTS.md", ".cursor/rules/app.mdc", "README.md", "docs/guide.md", "docs/deep/queue.md"]);
    assert.deepEqual(asked(seen[0].prompt), [1, 2, 3, 4, 5, 6, 7, 8, 9]);
    assert.match(logs[0], /Reading 6 notes in 1 agent call, on opus\./);
    assert.match(logs[1], /^ {2}1\/1 CLAUDE\.md, AGENTS\.md and 4 more: 3 true, 2 false$/);
    assert.equal(last, "2 of 5 checkable claims false");
  });

  it("stops at the cap, and names what it left unread and how to read it", async () => {
    const seen = [];
    const { prose, last, logs } = await run(repository(), ["--limit", "2", "--jobs", "1"], judging(TRUTH, seen), SMALL);
    assert.deepEqual(seen.map((s) => pathsOf(s.prompt)), [["CLAUDE.md"], ["AGENTS.md", ".cursor/rules/app.mdc"]]);
    assert.match(logs[0], /Reading 3 notes in 2 agent calls, on opus\./);
    assert.match(prose, /Not read: README\.md, docs\/guide\.md, docs\/deep\/queue\.md\. A run makes at most 2 agent calls, to stay cheap\. Name the notes you want read, or pass --all\./);
    assert.equal(last, "1 of 2 checkable claims false");
  });

  it("leaves a note too long for the calls that are left unread, reads the shorter ones after it, and --all reads everything", async () => {
    const long = Array.from({ length: 400 }, (_, n) => `Fact ${n} names \`src/app.ts\` and it is a long line of words.`).join("\n\n");
    const dir = repository({ "README.md": long });
    const seen = [];
    const { report } = await run(dir, ["--limit", "3", "--jobs", "1"], judging(TRUTH, seen));
    assert.deepEqual(seen.map((s) => pathsOf(s.prompt)), [["CLAUDE.md", "AGENTS.md", ".cursor/rules/app.mdc", "docs/guide.md", "docs/deep/queue.md"]]);
    assert.match(report, /Not read: README\.md\.\n/);
    const all = await run(dir, ["--all"]);
    assert.doesNotMatch(all.report, /Not read/);
    assert.equal(all.last, "1 of 403 checkable claims false");
  });

  it("leaves out a note with no statement, test fixtures, changelogs and templates", async () => {
    const seen = [];
    const { report } = await run(repository({ "docs/empty.md": "# Only a title\n", "test/fixtures/post.md": "The app listens on port 4000.\n", ".changeset/calm-cats.md": "The app listens on port 4000.\n", "changelogs/1.x.md": "The app listens on port 4000.\n", ".github/ISSUE_TEMPLATE.md": "The app listens on port 4000.\n" }), [], judging(TRUTH, seen));
    assert.deepEqual(pathsOf(seen[0].prompt), ["CLAUDE.md", "AGENTS.md", ".cursor/rules/app.mdc", "README.md", "docs/guide.md", "docs/deep/queue.md"]);
    assert.match(report, /Read 6 notes: /);
    assert.doesNotMatch(report, /Not read|empty\.md|fixtures|changeset|changelogs|ISSUE_TEMPLATE/);
  });

  it("reads the notes that are named, whole and without the cap, and refuses one that is not in the commit", async () => {
    const dir = repository();
    const seen = [];
    const { report, last } = await run(join(dir, "docs"), ["guide.md", "../CHANGELOG.md", "--limit", "1"], judging(TRUTH, seen));
    assert.deepEqual(seen.flatMap((s) => pathsOf(s.prompt)).sort(), ["CHANGELOG.md", "docs/guide.md"]);
    assert.doesNotMatch(report, /Not read/);
    assert.equal(last, "1 of 2 checkable claims false");
    const refused = await run(dir, ["docs/none.md"], async () => assert.fail("no agent call"));
    assert.equal(refused.code, 2);
    assert.match(refused.logs[0], /Not in commit \w+: docs\/none\.md\./);
  });

  it("--dry-run shows what a run would read and its agent calls, and calls no agent", async () => {
    const { code, report } = await run(repository(), ["--dry-run", "--limit", "2"], async () => assert.fail("no agent call"), SMALL);
    assert.equal(code, 0);
    assert.match(report, /A run would read 3 notes in 2 agent calls, on opus:\n\n {2}CLAUDE\.md {17}3 statements\n {2}AGENTS\.md {18}1 statement\n {2}\.cursor\/rules\/app\.mdc {6}1 statement\n\nNot read: README\.md, docs\/guide\.md, docs\/deep\/queue\.md\.\n/);
  });

  it("shows the evidence one file to a line, with that file's lines together", async () => {
    const { report } = await run(repository(), ["CLAUDE.md"], judging((text) => (text.includes("port 4000") ? { verdict: "false", says: "It is port 3000.", evidence: "src/app.ts:1,package.json:2; package.json:4-5, src/" } : null)));
    assert.match(report, /\n {2}See: {12}src\/app\.ts:1\n {18}package\.json:2,4-5\n {18}src\/\n/);
  });

  it("tells the agent which folders are submodules, so their empty folders are not read as missing code", async () => {
    const dir = repository();
    const other = repository();
    git(dir, "-c", "protocol.file.allow=always", "submodule", "add", "-q", other, "libs/other");
    git(dir, "commit", "-q", "-m", "add a submodule");
    const seen = [];
    await run(dir, ["CLAUDE.md"], judging(TRUTH, seen));
    assert.match(seen[0].prompt, /These folders are git submodules: `libs\/other\/`\. .+ answer `unsure`, never `false`\./);
    const plain = [];
    await run(repository(), ["CLAUDE.md"], judging(TRUTH, plain));
    assert.doesNotMatch(plain[0].prompt, /submodule/);
  });

  it("reads another commit with --ref", async () => {
    const dir = repository();
    commit(dir, { "CLAUDE.md": "The app listens on port 3000.\n" }, "fix the note");
    assert.equal((await run(dir, ["CLAUDE.md"], judging(() => ({ verdict: "true", evidence: "src/app.ts:1" })))).last, "0 of 1 checkable claims false");
    assert.equal((await run(dir, ["CLAUDE.md", "--ref", "HEAD~1"])).last, "1 of 2 checkable claims false");
  });

  it("sends a long note in parts and asks about each statement once", async () => {
    const long = Array.from({ length: 300 }, (_, n) => `Fact ${n} names \`src/app.ts\` and it is a long line of words.`).join("\n\n");
    const seen = [];
    const { last } = await run(repository({ "docs/long.md": long }), ["docs/long.md"], judging(TRUTH, seen));
    assert.ok(seen.length > 1);
    assert.match(seen[0].prompt, /### `docs\/long\.md` \(part 1 of \d+, lines 1 to \d+\)/);
    assert.deepEqual(seen.flatMap((s) => asked(s.prompt)).sort((a, b) => a - b), Array.from({ length: 300 }, (_, n) => n + 1));
    assert.equal(last, "0 of 300 checkable claims false");
  });
});

describe("what the tool holds whatever the agent says", () => {
  it("does not count a true or a false whose evidence cannot be opened in the room", async () => {
    const answers = {
      "port 4000": { verdict: "false", says: "It is port 3000.", evidence: "src/server.ts:1" },
      "npm test": { verdict: "true", evidence: "package.json:99" },
      "Be brief": { verdict: "false", says: "It is long.", evidence: "../outside/passwd" },
    };
    const { report, last } = await run(repository(), ["CLAUDE.md"], judging((text) => Object.entries(answers).find(([k]) => text.includes(k))?.[1]));
    assert.doesNotMatch(report, /disagree/);
    assert.match(report, /Not counted: 3 whose evidence did not open\./);
    assert.equal(last, "0 of 0 checkable claims false");
  });

  it("takes evidence that names several places, a folder, or the root", async () => {
    const answers = {
      "port 4000": { verdict: "false", says: "It is port 3000.", evidence: "`src/app.ts:1`, package.json:2-4" },
      "npm test": { verdict: "true", evidence: "src/" },
      "Be brief": { verdict: "false", says: "No such thing exists.", evidence: "." },
    };
    const { last } = await run(repository(), ["CLAUDE.md"], judging((text) => Object.entries(answers).find(([k]) => text.includes(k))?.[1]));
    assert.equal(last, "2 of 3 checkable claims false");
  });

  it("asks again only about the statements that got no full answer, and reports those that never get one", async () => {
    const seen = [];
    const agent = judging((text) => {
      if (text.includes("port 4000")) return { verdict: "false", evidence: "src/app.ts:1" };
      if (text.includes("npm test")) return seen.length > 1 ? { verdict: "true", evidence: "package.json:3" } : { verdict: "maybe" };
      return null;
    }, seen);
    const { code, report, last } = await run(repository(), ["CLAUDE.md"], agent);
    assert.deepEqual(seen.map((s) => asked(s.prompt)), [[1, 2, 3], [1, 2], [1]]);
    assert.match(seen[1].prompt, /Answer only for these marks: 1, 2\. The others are already answered\./);
    assert.match(report, /Not counted: 1 that got no answer\.\nRun it again to ask once more\./);
    assert.equal(last, "0 of 1 checkable claims false");
    assert.equal(code, 1);
  });

  it("makes a failed call again, and when every call fails counts nothing and says why", async () => {
    let calls = 0;
    const flaky = async (job) => {
      if (++calls === 1) throw new Error("the agent ran out of turns");
      return judging(TRUTH)(job);
    };
    assert.equal((await run(repository(), ["CLAUDE.md"], flaky)).last, "1 of 2 checkable claims false");
    const { code, prose, last } = await run(repository(), ["CLAUDE.md"], async () => ({ text: "I could not finish." }));
    assert.match(prose, /The check did not finish, so there is no count yet\./);
    assert.doesNotMatch(prose, /make no claim/);
    assert.match(prose, /Not counted: 3 that got no answer\. An agent call failed \(the answer holds no JSON object with claims\)\. Run it again to ask once more\./);
    assert.equal(last, "0 of 0 checkable claims false");
    assert.equal(code, 1);
  });

  it("stops the whole run at once on an error no retry can fix, and prints what to do", async () => {
    let calls = 0;
    const { code, report, logs } = await run(repository(), ["--jobs", "1"], async () => {
      calls++;
      throw new Stop("Claude Code is not signed in.");
    });
    assert.equal(calls, 1);
    assert.equal(report, "");
    assert.equal(logs.at(-1), "Claude Code is not signed in.");
    assert.equal(code, 1);
  });

  it("refuses a bad argument or a folder that is no repository with exit 2, and calls no agent", async () => {
    const never = async () => assert.fail("no agent call");
    const dir = repository();
    for (const argv of [["--limit", "0"], ["--jobs", "x"], ["--max-turns", "5"], ["--wat"], ["--ref"], ["compare", "one.json"]]) assert.equal((await run(dir, argv, never)).code, 2, argv.join(" "));
    assert.equal((await run(dir, ["--ref", "no-such-ref"], never)).code, 2);
    const outside = await run(mkdtempSync(join(tmpdir(), "claim-check-none-")), [], never);
    assert.equal(outside.code, 2);
    assert.match(outside.logs[0], /claim-check runs inside a git repository/);
  });
});

describe("what a run says when there is nothing false to show", () => {
  it("says that no checked claim is false, and that this says nothing about the notes it did not read", async () => {
    const { prose, last } = await run(repository(), ["--limit", "1"], judging(() => ({ verdict: "true", evidence: "src/app.ts:1" })), SMALL);
    assert.match(prose, /No claim it checked is false\. That holds for the notes it read, at this commit\. It says nothing about the 5 notes it did not read\./);
    assert.doesNotMatch(prose, /disagree|Before you change/);
    assert.equal(last, "0 of 3 checkable claims false");
  });

  it("says that notes of advice hold nothing to count", async () => {
    const { prose, last, code } = await run(repository(), ["CLAUDE.md"], judging(() => null));
    assert.match(prose, /These notes make no claim that the code can settle, so there is nothing to count\. That is usual for notes that hold advice and reasons\./);
    assert.equal(last, "0 of 0 checkable claims false");
    assert.equal(code, 0);
  });

  it("says where it looked when the commit holds no notes, and calls no agent", async () => {
    const bare = repository();
    git(bare, "rm", "-q", ...Object.keys(NOTES));
    git(bare, "commit", "-q", "-m", "no notes");
    const { prose, last, code } = await run(bare, [], async () => assert.fail("no agent call"));
    assert.match(prose, /It found no notes to check in this commit\. It looks for CLAUDE\.md, AGENTS\.md and other agent files, then the README and the notes under docs\/\./);
    assert.equal(last, "0 of 0 checkable claims false");
    assert.equal(code, 0);
  });
});

describe("saving and comparing runs", () => {
  it("--json saves every verdict and --md a report that also lists the true claims", async () => {
    const dir = repository();
    const out = mkdtempSync(join(tmpdir(), "claim-check-out-"));
    await run(dir, ["--json", join(out, "run.json"), "--md", join(out, "run.md")]);
    const saved = JSON.parse(readFileSync(join(out, "run.json"), "utf8"));
    assert.equal(saved.tool, "claim-check");
    assert.deepEqual(saved.models, ["model-1"]);
    assert.equal(saved.calls, 1);
    assert.equal(saved.cost, 0.25);
    assert.deepEqual(saved.notes[0].statements, [
      { id: 1, line: 3, text: "The app listens on port 4000.", verdict: "false", says: "The app listens on port 3000.", evidence: "src/app.ts:1" },
      { id: 2, line: 3, text: "Run `npm test` before a commit.", verdict: "true", evidence: "package.json:3" },
      { id: 3, line: 5, text: "Be brief.", verdict: "none" },
    ]);
    const md = readFileSync(join(out, "run.md"), "utf8");
    assert.match(md, /^# claim-check: .+ at \w+\n\n\*\*2 of 5 checkable claims false\*\*\n/);
    assert.match(md, /\*\*CLAUDE\.md:3\*\*\n\n- The note says: The app listens on port 4000\.\n- The code says: The app listens on port 3000\.\n- See: `src\/app\.ts:1`\n/);
    assert.match(md, /## Claims it found true\n\n- CLAUDE\.md:3: Run `npm test` before a commit\. \(`package\.json:3`\)\n/);
    assert.match(md, /## Claims it could not settle\n\n- docs\/deep\/queue\.md:1: Jobs wait in the `jobs` table\.\n/);
  });

  it("compare gives the share of the statements both runs settled that got the same verdict, and counts apart those only one run settled", async () => {
    const dir = repository();
    const out = mkdtempSync(join(tmpdir(), "claim-check-out-"));
    await run(dir, ["--json", join(out, "a.json")]);
    const other = (text) => (text.includes("npm run serve") ? { verdict: "true", evidence: "package.json:4" } : text.includes("`jobs` table") ? { verdict: "true", evidence: "src/app.ts:1" } : TRUTH(text));
    await run(dir, ["--json", join(out, "b.json")], judging(other));
    const { code, report, prose, last } = await run(out, ["compare", "a.json", "b.json"]);
    assert.equal(code, 0);
    assert.match(report, /^First run: {2}2 of 5 checkable claims false\nSecond run: 1 of 6 checkable claims false\n/);
    assert.match(report, /Both runs settled 5 statements, and gave the same verdict on 4 of them\.\n/);
    assert.match(prose, /1 more statement was settled by one run only: the other was unsure, or saw no claim\. That moves the count, not the verdicts\. With those taken as differences, the runs agree on 66\.7%\./);
    assert.match(report, /Where the verdicts differ:\n\nREADME\.md:5\n {2}The note says: {2}npm run serve\n {2}First run: {6}false\n {2}Second run: {5}true\n\n80\.0% of verdicts agree\n$/);
    assert.equal(last, "80.0% of verdicts agree");
  });

  it("compare refuses two runs of different commits", async () => {
    const dir = repository();
    const out = mkdtempSync(join(tmpdir(), "claim-check-out-"));
    await run(dir, ["--json", join(out, "a.json")]);
    commit(dir, { "src/app.ts": "export const port = 4000;\n" }, "move the port");
    await run(dir, ["--json", join(out, "b.json")]);
    const { code, logs } = await run(out, ["compare", "a.json", "b.json"]);
    assert.equal(code, 2);
    assert.match(logs[0], /These runs read different commits/);
  });
});
