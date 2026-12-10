/**
 * Which notes a run reads, and in what order. The notes an agent reads on
 * every task come first: the agent files and the rules. Then the root's other
 * notes, starting with the README; then skills and commands, which an agent
 * opens only for one kind of task; then the rest, nearest the root first. A
 * cap on the number of agent calls keeps a run cheap, and whatever it leaves
 * unread is named in the report.
 */
import { isNote } from "./room.mjs";

/** The root's agent files, in the order they are read. */
const ROOT_AGENT_FILES = ["CLAUDE.md", "AGENTS.md", "GEMINI.md", ".cursorrules", ".windsurfrules", ".clinerules", ".goosehints", ".github/copilot-instructions.md"];
const AGENT_NAMES = new Set(["CLAUDE.md", "AGENTS.md", "GEMINI.md", ".cursorrules", ".windsurfrules", ".clinerules", ".goosehints"]);
const RULE_FOLDERS = /(^|\/)(\.(claude|cursor|windsurf|roo)\/rules|\.clinerules|\.kiro\/steering|\.github\/instructions)\//;
const AGENT_FOLDERS = /(^|\/)\.(claude|cursor|windsurf|roo|kiro|codex|agents)\//;

/** Notes that record the past or the law, that belong to someone else's code, or that are test data: never read. */
const NEVER_NAMES = /^(changelog|changes|history|releases?|release[-_]notes|licen[cs]e|notice|cla|code[-_]of[-_]conduct|security|authors|contributors|pull[-_]request[-_]template|issue[-_]template)([-_.].*)?$/i;
const NEVER_FOLDERS = /(^|\/)(node_modules|vendor|third[-_]party|dist|build|\.git|\.changeset|changelogs?|ISSUE_TEMPLATE|PULL_REQUEST_TEMPLATE|fixtures?|__fixtures__|testdata|test[-_]data|snapshots|__snapshots__)\//;

const depth = (path) => path.split("/").length;
const name = (path) => path.slice(path.lastIndexOf("/") + 1);

/** 1: the root's agent files. 2: agent files deeper down, and rules. 3: the root's other notes. 4: skills, commands and other agent notes. 5: the rest. */
function tier(path) {
  if (ROOT_AGENT_FILES.includes(path)) return 1;
  if (AGENT_NAMES.has(name(path)) || RULE_FOLDERS.test(path)) return 2;
  if (depth(path) === 1) return 3;
  return AGENT_FOLDERS.test(path) ? 4 : 5;
}

/** The notes of a commit that a run may read, in reading order. */
export function candidates(paths) {
  const rank = (p) => [tier(p), tier(p) === 1 ? ROOT_AGENT_FILES.indexOf(p) : 0, tier(p) === 3 && /^readme\b/i.test(p) ? 0 : 1, depth(p)];
  return paths
    .filter((p) => isNote(p) && !NEVER_NAMES.test(name(p)) && !NEVER_FOLDERS.test(p))
    .sort((a, b) => {
      const [ra, rb] = [rank(a), rank(b)];
      for (let i = 0; i < ra.length; i++) if (ra[i] !== rb[i]) return ra[i] - rb[i];
      return a < b ? -1 : a > b ? 1 : 0;
    });
}

const bytesOf = (text) => Buffer.byteLength(text, "utf8");

/**
 * Takes notes in reading order and packs them into agent calls of at most
 * `partBytes`, `limit` calls at most. A long note goes in parts, one call
 * each; short notes share a call, so a one-line note never costs a call of
 * its own. A note is never cut by the cap: one that does not fit is left
 * unread, and a shorter one after it may still be read, until the last call
 * is open and the next note does not fit in it. The first note is always
 * read, whatever its length, so a run never ends with nothing. A note with
 * no statement is left out, and one too long for what is left is never
 * opened.
 * @param {string[]} paths in reading order
 * @param {number} limit the most agent calls, or Infinity
 * @param {(path: string) => number} sizeOf the note's size in bytes
 * @param {(path: string, base: number) => ReturnType<import("./statements.mjs").prepare>} cutOf the note cut into parts, its marks starting after `base`
 */
export function plan(paths, limit, sizeOf, cutOf, partBytes) {
  const read = [];
  const unread = [];
  /** @type {{ bytes: number, pieces: { at: number, path: string, label: string, text: string, marks: number[] }[] }[]} */
  const calls = [];
  let marks = 0;
  let full = false;
  for (const path of paths) {
    const bytes = sizeOf(path);
    const spare = limit - calls.length;
    const open = calls.length ? partBytes - calls[calls.length - 1].bytes : 0;
    const cut = full || (calls.length && Math.ceil(Math.max(0, bytes - open) / partBytes) > spare) ? null : cutOf(path, marks);
    if (cut && !cut.statements.length) continue;
    let added = 0;
    let filled = partBytes - open;
    for (const part of cut?.parts ?? []) {
      const size = bytesOf(part.text);
      if (filled + size > partBytes) [added, filled] = [added + 1, size];
      else filled += size;
    }
    if (!cut || (calls.length && added > spare)) {
      unread.push({ path, bytes });
      full ||= spare === 0;
      continue;
    }
    cut.parts.forEach((part, k) => {
      const size = bytesOf(part.text);
      if (!calls.length || calls[calls.length - 1].bytes + size > partBytes) calls.push({ bytes: 0, pieces: [] });
      const call = calls[calls.length - 1];
      call.bytes += size;
      call.pieces.push({ at: read.length, path, label: cut.parts.length > 1 ? `part ${k + 1} of ${cut.parts.length}, lines ${part.from} to ${part.to}` : "", text: part.text, marks: part.marks });
    });
    read.push({ path, bytes, cut });
    marks += cut.statements.length;
  }
  return { read, unread, calls };
}
