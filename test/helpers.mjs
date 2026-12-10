import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { main } from "../scripts/claim-check.mjs";

export function git(cwd, ...args) {
  return execFileSync("git", ["-c", "user.name=test", "-c", "user.email=test@example.com", "-c", "commit.gpgsign=false", ...args], { cwd, encoding: "utf8" }).trim();
}

export function commit(dir, files, message = "change") {
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), text);
  }
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", message);
}

export const NOTES = {
  "CLAUDE.md": "# Notes\n\nThe app listens on port 4000. Run `npm test` before a commit.\n\n- Be brief.\n",
  "AGENTS.md": "See CLAUDE.md for the rules.\n",
  "README.md": "# App\n\n```bash\nnpm run dev\nnpm run serve\n```\n",
  "docs/guide.md": "The entry point is `src/app.ts`.\n",
  "docs/deep/queue.md": "Jobs wait in the `jobs` table.\n",
  "CHANGELOG.md": "The app moved to port 4000.\n",
  ".cursor/rules/app.mdc": "---\nglobs: src/**\n---\nKeep every example short.\n",
};

/** A repository with code, notes, a link, and `extra`, all in one commit. */
export function repository(extra = {}) {
  const dir = mkdtempSync(join(tmpdir(), "claim-check-test-"));
  git(dir, "init", "-q", "-b", "main");
  symlinkSync("/etc", join(dir, "outside"));
  commit(dir, {
    "src/app.ts": "export const port = 3000;\n",
    "package.json": '{\n  "scripts": {\n    "test": "node --test",\n    "dev": "node src/app.ts"\n  }\n}\n',
    ".cursor/hook.sh": "echo checked\n",
    ...NOTES,
    ...extra,
  }, "first");
  return dir;
}

/** The marks of the statements a prompt asks about: those named in its "only" line, else every mark of its note. */
export function asked(prompt) {
  const only = prompt.match(/Answer only for these marks: ([\d, ]+)\./);
  if (only) return only[1].split(", ").map(Number);
  return [...prompt.slice(prompt.lastIndexOf("<note>")).matchAll(/⟦(\d+)⟧/g)].map((m) => Number(m[1]));
}

/** The text that follows a mark in a prompt's note, up to the next mark or the line's end. */
export function textOf(prompt, id) {
  const note = prompt.slice(prompt.lastIndexOf("<note>"));
  return note.slice(note.indexOf(`⟦${id}⟧`)).match(/^⟦\d+⟧ ([^\n⟦]*)/)[1].trim();
}

export const pathOf = (prompt) => prompt.match(/## The note: `([^`]+)`/)[1];

/**
 * A fake agent. `judge(text, path)` gives a statement's row without its id,
 * or nothing when the statement makes no claim.
 */
export function judging(judge, seen = []) {
  return async ({ room, prompt }) => {
    seen.push({ room, prompt });
    const claims = [];
    const none = [];
    for (const id of asked(prompt)) {
      const row = judge(textOf(prompt, id), pathOf(prompt), { room, prompt, id });
      if (row) claims.push({ id, ...row });
      else none.push(id);
    }
    return { text: `Checked.\n${JSON.stringify({ claims, no_claim: none })}`, cost: 0.25, models: ["model-1"] };
  };
}

/** What the fixture's code says about its notes. */
export const TRUTH = (text) => {
  if (text.includes("port 4000")) return { verdict: "false", says: "The app listens on port 3000.", evidence: "src/app.ts:1" };
  if (text.includes("npm run serve")) return { verdict: "false", says: "No `serve` script exists; `dev` starts the app.", evidence: "package.json:2" };
  if (text.includes("npm test") || text.includes("npm run dev")) return { verdict: "true", evidence: "package.json:3" };
  if (text.includes("src/app.ts")) return { verdict: "true", evidence: "src/app.ts:1" };
  if (text.includes("`jobs` table")) return { verdict: "unsure" };
  return null;
};

/** Runs the tool in `cwd` and returns its exit code, its report (and the report on one line, as `prose`), its last line and its progress lines. */
export async function run(cwd, argv, agent = judging(TRUTH)) {
  let report = "";
  const logs = [];
  const code = await main(argv, { cwd, agent, out: (text) => (report += text), log: (line) => logs.push(line) });
  return { code, report, logs, prose: report.replace(/\s+/g, " "), last: report.trimEnd().split("\n").pop() };
}
