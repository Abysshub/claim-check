#!/usr/bin/env node
/**
 * claim-check: counts the checkable claims in a repository's notes that are
 * false against its code.
 *
 *   claim-check [<note>...] [--all] [--limit <n>] [--ref <ref>] [--model <model>]
 *               [--jobs <n>] [--max-turns <n>] [--json <file>] [--md <file>] [--dry-run]
 *   claim-check compare <first.json> <second.json>
 *
 * Run it inside a git repository. It reads one commit (HEAD, or --ref), never
 * the working folder, and changes nothing. With no note named it reads the
 * agent files first, then the README and the docs, up to --limit agent calls
 * (8 by default); --all lifts the cap, and named notes are read in full. The
 * report goes to standard output and ends with one line, "N of M checkable
 * claims false"; progress goes to standard error. --dry-run shows what a run
 * would read and calls no agent. --json saves every verdict, and `compare`
 * tells how far two such files of one commit agree.
 *
 * Exit 0 when every statement got an answer, 1 when some did not or the run
 * was stopped, 2 on bad arguments.
 */
import { readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { basename, relative, resolve } from "node:path";

import { claudeAgent, Stop } from "./agent.mjs";
import { checkPart } from "./check.mjs";
import { candidates, plan } from "./documents.mjs";
import { compare, markdown, preview, tally, terminal } from "./report.mjs";
import { buildRoom, git, tracked } from "./room.mjs";
import { PART_BYTES, prepare } from "./statements.mjs";

const USAGE = [
  "usage: claim-check [<note>...] [--all] [--limit <n>] [--ref <ref>] [--model <model>]",
  "                   [--jobs <n>] [--max-turns <n>] [--json <file>] [--md <file>] [--dry-run]",
  "       claim-check compare <first.json> <second.json>",
].join("\n");

const DEFAULTS = { limit: 8, jobs: 4, "max-turns": 40, model: "opus" };
const SWITCHES = new Set(["all", "help", "dry-run"]);
const VALUES = new Set(["limit", "ref", "model", "jobs", "max-turns", "json", "md"]);
const isCount = (n) => Number.isInteger(n) && n > 0;

function parseArgs(argv) {
  const flags = new Map();
  const words = [];
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "-h") flags.set("help", "");
    else if (!arg.startsWith("--")) words.push(arg);
    else if (SWITCHES.has(arg.slice(2))) flags.set(arg.slice(2), "");
    else if (VALUES.has(arg.slice(2)) && argv[i + 1] !== undefined) flags.set(arg.slice(2), argv[++i]);
    else return null;
  }
  return { flags, words };
}

/**
 * @param {string[]} argv
 * @param {{ agent?: import("./agent.mjs").Agent, cwd?: string, out?: (text: string) => void, log?: (line: string) => void }} deps
 */
export async function main(argv, deps = {}) {
  const out = deps.out ?? ((text) => process.stdout.write(text));
  const log = deps.log ?? ((line) => process.stderr.write(`${line}\n`));
  const cwd = deps.cwd ?? process.cwd();
  const args = parseArgs(argv);
  if (!args || args.flags.has("help")) {
    log(USAGE);
    return args ? 0 : 2;
  }
  const { flags, words } = args;

  if (words[0] === "compare") {
    if (words.length !== 3) {
      log(USAGE);
      return 2;
    }
    try {
      const [a, b] = words.slice(1).map((file) => JSON.parse(readFileSync(resolve(cwd, file), "utf8")));
      out(compare(a, b).text);
      return 0;
    } catch (e) {
      log(e.message);
      return 2;
    }
  }

  const number = (key) => Number(flags.get(key) ?? DEFAULTS[key]);
  const [limit, jobs, maxTurns] = [number("limit"), number("jobs"), number("max-turns")];
  if (!isCount(limit) || !isCount(jobs) || !isCount(maxTurns) || maxTurns < 10) {
    log(USAGE);
    return 2;
  }
  const model = flags.get("model") ?? DEFAULTS.model;
  const ref = flags.get("ref") ?? "HEAD";

  let dir;
  let commit;
  try {
    dir = git(cwd, "rev-parse", "--show-toplevel").trim();
    commit = git(dir, "rev-parse", "--short", `${ref}^{commit}`).trim();
  } catch {
    log(`claim-check runs inside a git repository, on a commit. It found none here${flags.has("ref") ? ` for ${ref}` : ""}.`);
    return 2;
  }

  const files = tracked(dir, ref).filter((f) => f.mode !== "120000" && f.mode !== "160000");
  const sizes = new Map(files.map((f) => [f.path, f.size]));
  const named = words.map((w) => relative(realpathSync(dir), resolve(realpathSync(cwd), w)).split("\\").join("/"));
  const missing = named.filter((p) => !sizes.has(p));
  if (missing.length) {
    log(`Not in commit ${commit}: ${missing.join(", ")}. claim-check reads committed notes only.`);
    return 2;
  }

  const capped = !named.length && !flags.has("all");
  const order = named.length ? named : candidates(files.map((f) => f.path));
  const { read, unread } = plan(order, capped ? limit : Infinity, (path) => sizes.get(path), (path) => prepare(git(dir, "show", `${ref}:${path}`)), PART_BYTES);

  if (flags.has("dry-run")) {
    out(preview({ repo: basename(dir), commit, model, limit, read: read.map((n) => ({ path: n.path, calls: n.cut.parts.length, statements: n.cut.statements.length })), unread }));
    return 0;
  }

  const started = Date.now();
  const result = {
    tool: "claim-check",
    format: 1,
    repo: basename(dir),
    commit,
    date: new Date().toLocaleDateString("sv"),
    model,
    models: [],
    limit,
    dirty: !flags.has("ref") && git(dir, "status", "--porcelain").trim() !== "",
    notes: read.map((n) => ({ path: n.path, bytes: n.bytes, statements: n.cut.statements.map(({ id, line, text }) => ({ id, line, text, verdict: "unanswered" })) })),
    unread,
    calls: 0,
    cost: 0,
    seconds: 0,
  };

  const queue = read.flatMap((n, at) => n.cut.parts.map((part, k) => ({ at, path: n.path, part, label: n.cut.parts.length > 1 ? `part ${k + 1} of ${n.cut.parts.length}, lines ${part.from} to ${part.to}` : "" })));
  const total = queue.length;
  let stopped = "";
  if (total) {
    log(`claim-check: ${basename(dir)} at ${commit}. Reading ${read.length} of ${order.length} notes in ${total} agent calls, on ${model}. This takes some minutes.`);
    const agent = deps.agent ?? claudeAgent({ model, maxTurns });
    const { room, removed, submodules } = buildRoom(dir, ref);
    const models = new Set();
    let done = 0;
    try {
      const worker = async () => {
        for (let job = queue.shift(); job && !stopped; job = queue.shift()) {
          const checked = await checkPart(agent, { room, path: job.path, part: job.label, note: job.part.text, ids: job.part.ids, removed, submodules, turns: maxTurns - 5 });
          const byId = new Map(result.notes[job.at].statements.map((s) => [s.id, s]));
          for (const [id, answer] of checked.answers) Object.assign(byId.get(id), answer);
          result.calls += checked.calls;
          result.cost += checked.cost;
          for (const m of checked.models) models.add(m);
          const verdicts = [...checked.answers.values()];
          const n = (v) => verdicts.filter((a) => a.verdict === v).length;
          log(`  ${++done}/${total} ${job.path}${job.label ? ` (${job.label})` : ""}: ${n("true")} true, ${n("false")} false${n("unanswered") ? `, ${n("unanswered")} unanswered` : ""}`);
        }
      };
      await Promise.all(Array.from({ length: jobs }, () => worker().catch((e) => {
        if (!(e instanceof Stop)) throw e;
        stopped = e.message;
      })));
    } finally {
      rmSync(room, { recursive: true, force: true });
    }
    result.models = [...models].sort();
  }
  result.seconds = Math.round((Date.now() - started) / 1000);
  result.cost = Math.round(result.cost * 10000) / 10000;

  if (stopped) {
    log(stopped);
    return 1;
  }
  if (flags.has("json")) writeFileSync(resolve(cwd, flags.get("json")), `${JSON.stringify(result, null, 2)}\n`);
  if (flags.has("md")) writeFileSync(resolve(cwd, flags.get("md")), markdown(result));
  out(terminal(result));
  return tally(result).unanswered ? 1 : 0;
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(new URL(import.meta.url).pathname)) {
  main(process.argv.slice(2)).then((code) => process.exit(code), (e) => {
    process.stderr.write(`claim-check failed: ${e?.message ?? e}\n`);
    process.exit(1);
  });
}
