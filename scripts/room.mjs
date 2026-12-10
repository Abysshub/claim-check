/**
 * The clean room: a copy of a repository's code at one commit, with every
 * note taken out, so the notes under audit cannot steer the agent that judges
 * them. It is built from the commit's tree, never from the working folder.
 */
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve, sep } from "node:path";

export function git(dir, ...args) {
  return execFileSync("git", ["-C", dir, ...args], { encoding: "utf8", maxBuffer: 256 * 1024 * 1024, stdio: ["ignore", "pipe", "pipe"] });
}

const PROSE = /\.(md|mdx|mdc|markdown|rst|adoc)$/i;
/** Instruction files for coding agents that carry no prose extension. */
const AGENT_FILES = new Set([".cursorrules", ".windsurfrules", ".clinerules", ".goosehints", "llms.txt", "llms-full.txt"]);

/** A note: a prose file, or an instruction file for a coding agent. */
export const isNote = (path) => PROSE.test(path) || AGENT_FILES.has(path.slice(path.lastIndexOf("/") + 1));

/** Every file of the commit, with its git mode and its size in bytes. */
export function tracked(dir, ref) {
  return git(dir, "ls-tree", "-r", "-l", "-z", ref)
    .split("\0")
    .filter(Boolean)
    .map((entry) => {
      const [meta, path] = entry.split("\t");
      const [mode, , , size] = meta.split(/\s+/);
      return { mode, path, size: Number(size) || 0 };
    });
}

/**
 * Builds the room in a fresh temp folder. Returns its path, what it took out,
 * and the commit's submodules, which git leaves as empty folders; the caller
 * removes the room. A symbolic link goes too, because it could lead the agent
 * out of the room, and it is listed with the notes, so the agent knows that
 * the path exists (a `CLAUDE.md` that links to `AGENTS.md` is common).
 */
export function buildRoom(dir, ref) {
  const room = mkdtempSync(join(tmpdir(), "claim-check-room-"));
  const tar = `${room}.tar`;
  try {
    git(dir, "archive", "--format=tar", "-o", tar, ref);
    execFileSync("tar", ["-xf", tar, "-C", room]);
  } finally {
    rmSync(tar, { force: true });
  }
  const removed = [];
  const submodules = [];
  for (const { path, mode } of tracked(dir, ref)) {
    if (mode === "160000") submodules.push(path);
    if (mode !== "120000" && !isNote(path)) continue;
    rmSync(join(room, path), { recursive: true, force: true });
    removed.push(path);
  }
  return { room, removed, submodules };
}

/** The file or folder a path names inside the room, or null when it names nothing there or leads outside. */
function inRoom(room, path) {
  const full = resolve(room, path);
  if (full !== room && !full.startsWith(room + sep)) return null;
  return existsSync(full) ? full : null;
}

/**
 * Whether the evidence of a verdict can be opened: one or more places,
 * separated by commas or semicolons, each a path in the room with an optional
 * `:line` or `:line-line`. Words after a place are ignored. A line past the
 * end of its file fails, as does a path the room does not hold.
 */
export function opens(room, evidence) {
  const places = String(evidence ?? "").split(/[,;]/).map((p) => p.trim().replace(/^[`(]+/, "").split(/\s/)[0].replace(/[`)]+$/, "")).map((p) => (p.length > 1 ? p.replace(/[.:]+$/, "") : p)).filter(Boolean);
  if (!places.length) return false;
  return places.every((place) => {
    const [, path, line] = place.match(/^(.+?)(?::(\d+)(?:-\d+)?)?$/) ?? [];
    const full = path && inRoom(room, path.replace(/^\.\/+(?=.)/, ""));
    if (!full) return false;
    if (!line || !statSync(full).isFile()) return true;
    return Number(line) >= 1 && Number(line) <= readFileSync(full, "utf8").split("\n").length;
  });
}
