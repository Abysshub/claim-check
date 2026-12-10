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

/** Notes that record the past or the law, or that belong to someone else's code: never read. */
const NEVER_NAMES = /^(changelog|changes|history|releases?|release[-_]notes|licen[cs]e|notice|code[-_]of[-_]conduct|security|authors|contributors|pull[-_]request[-_]template)([-_.].*)?$/i;
const NEVER_FOLDERS = /(^|\/)(node_modules|vendor|third[-_]party|dist|build|\.git|ISSUE_TEMPLATE|PULL_REQUEST_TEMPLATE)\//;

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

/**
 * Takes notes in order while their agent calls fit under `limit`. A note is
 * never cut by the cap: one that does not fit is left unread, and a shorter
 * one after it may still be read. The first note that needs a call is always
 * read, whatever its length, so a run never ends with nothing. A note too
 * long for the calls that are left is never opened.
 * @param {string[]} paths in reading order
 * @param {number} limit the most agent calls, or Infinity
 * @param {(path: string) => number} sizeOf the note's size in bytes
 * @param {(path: string) => { parts: unknown[] }} cutOf the note cut into parts, one agent call each
 */
export function plan(paths, limit, sizeOf, cutOf, partBytes) {
  const read = [];
  const unread = [];
  let calls = 0;
  for (const path of paths) {
    const bytes = sizeOf(path);
    const left = calls > 0 ? limit - calls : Infinity;
    const cut = Math.ceil(bytes / partBytes) > left ? null : cutOf(path);
    if (cut && cut.parts.length <= left) {
      read.push({ path, bytes, cut });
      calls += cut.parts.length;
    } else unread.push({ path, bytes });
  }
  return { read, unread };
}
