/**
 * The notes of one call go to the clean-room agent, and each of their
 * statements comes back with an answer. The tool holds two rules whatever the agent
 * says: every statement is answered or reported as unanswered, and a true or
 * false verdict counts only when its evidence can be opened in the room.
 */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { Stop } from "./agent.mjs";
import { opens } from "./room.mjs";

const TEMPLATE = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "..", "prompts", "check.md"), "utf8");

/** The agent learns which notes exist, so a note that names another is not marked false for it. */
const REMOVED_SHOWN = 400;

export function removedList(removed, shown = REMOVED_SHOWN) {
  if (!removed.length) return "(none)";
  const lines = removed.slice(0, shown).map((p) => `- ${p}`);
  if (removed.length > shown) lines.push(`- and ${removed.length - shown} more, not listed: a statement that names a note you do not see here cannot be checked, so it is no claim.`);
  return lines.join("\n");
}

/** A submodule is an empty folder in the room, so the agent is told not to read that as "the code is gone". */
export function submoduleNote(submodules = []) {
  if (!submodules.length) return "";
  return `\nThese folders are git submodules: ${submodules.map((p) => `\`${p}/\``).join(", ")}. Their content is another repository's and is not in your working directory, so each is an empty folder here. A claim about what is inside one cannot be checked: answer \`unsure\`, never \`false\`.\n`;
}

/** The notes of one agent call, each under its path, between note tags. */
const notesBlock = (pieces) => pieces.map((p) => `### \`${p.path}\`${p.label ? ` (${p.label})` : ""}\n\n<note>\n${p.text}\n</note>`).join("\n\n");

export function prompt({ pieces, removed, submodules, turns, only }) {
  const values = {
    notes: notesBlock(pieces),
    only: only ? `\nAnswer only for these marks: ${only.join(", ")}. The others are already answered.\n` : "",
    removed: removedList(removed),
    submodules: submoduleNote(submodules),
    turns: String(turns),
  };
  return TEMPLATE.replace(/\{\{(\w+)\}\}/g, (_, key) => values[key]);
}

/** Reads the agent's answer: the JSON object it ends with. Throws on anything else, so the call is made again. */
export function parseAnswer(answer) {
  // The answer ends with the object; prose before it may hold braces, so try each "{" from the last.
  const end = answer.lastIndexOf("}") + 1;
  let parsed;
  for (let at = answer.lastIndexOf("{", end); at >= 0 && parsed === undefined; at = at > 0 ? answer.lastIndexOf("{", at - 1) : -1) {
    try {
      const o = JSON.parse(answer.slice(at, end));
      if (o && typeof o === "object" && ("claims" in o || "no_claim" in o)) parsed = o;
    } catch { }
  }
  if (parsed === undefined) throw new Error("the answer holds no JSON object with claims");
  const claims = parsed.claims ?? [];
  const none = parsed.no_claim ?? [];
  if (!Array.isArray(claims) || !Array.isArray(none)) throw new Error("claims and no_claim must be lists");
  return { claims, none };
}

const VERDICTS = new Set(["true", "false", "unsure"]);
const oneLine = (s) => String(s).replace(/\s+/g, " ").trim();

/**
 * One row of the answer as the tool takes it, or null when the row is not a
 * full answer and its statement must be asked again. A true or false whose
 * evidence does not open becomes `unsure`, and keeps what it was in `dropped`.
 */
export function settle(row, room) {
  if (!row || !VERDICTS.has(row.verdict)) return null;
  if (row.verdict === "unsure") return { verdict: "unsure" };
  const says = typeof row.says === "string" ? oneLine(row.says) : "";
  if (row.verdict === "false" && !says) return null;
  if (!opens(room, row.evidence)) return { verdict: "unsure", dropped: row.verdict };
  const evidence = oneLine(row.evidence).replace(/\s*[,;]\s*/g, ", ");
  return row.verdict === "false" ? { verdict: "false", says, evidence } : { verdict: "true", evidence };
}

/**
 * Asks the agent about the notes of one call until every statement has an
 * answer, `attempts` calls at most. Each later call asks only for the marks
 * still open. Returns the answers by mark; one with no answer is `unanswered`,
 * with the last error when a call failed.
 */
export async function checkCall(agent, { room, pieces, removed, submodules, turns }, attempts = 3) {
  const marks = pieces.flatMap((p) => p.marks);
  const answers = new Map();
  let open = [...marks];
  let error = "";
  let cost = 0;
  let calls = 0;
  const models = new Set();
  for (let n = 0; n < attempts && open.length; n++) {
    calls++;
    try {
      const reply = await agent({ room, prompt: prompt({ pieces, removed, submodules, turns, only: open.length < marks.length ? open : null }) });
      cost += reply.cost ?? 0;
      for (const m of reply.models ?? []) models.add(m);
      const { claims, none } = parseAnswer(reply.text);
      // A mark given both a verdict and "no claim" keeps the verdict, which carries evidence.
      for (const row of claims) {
        const id = Number(row?.id);
        if (!open.includes(id) || answers.has(id)) continue;
        const settled = settle(row, room);
        if (settled) answers.set(id, settled);
      }
      const judged = new Set(claims.map((row) => Number(row?.id)));
      for (const id of none.map(Number)) if (open.includes(id) && !judged.has(id)) answers.set(id, { verdict: "none" });
      error = "";
    } catch (e) {
      if (e instanceof Stop) throw e;
      error = e instanceof Error ? e.message : String(e);
    }
    open = open.filter((id) => !answers.has(id));
  }
  for (const id of open) answers.set(id, { verdict: "unanswered", ...(error ? { error } : {}) });
  return { answers, cost, calls, models: [...models] };
}
