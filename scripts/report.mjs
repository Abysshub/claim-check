/**
 * The words of a run. A person reads this about their own notes, so it shows
 * each finding as two sentences side by side, what the note says and what
 * the code says, blames nobody, and says plainly what the count leaves out.
 * It always ends with the one line: "N of M checkable claims false".
 */

const WIDTH = 78;
const QUOTE = 280;

export const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const clip = (s, max = QUOTE) => (s.length > max ? `${s.slice(0, max - 1).trimEnd()}…` : s);

/** Wraps a text to the terminal's width; every line after the first starts under the first one's text. */
export function wrap(text, first = "", width = WIDTH) {
  const hang = " ".repeat(first.length);
  const lines = [];
  let line = first;
  for (const word of text.split(/\s+/).filter(Boolean)) {
    if (line.length > hang.length && line.length + word.length + (line === first ? 0 : 1) > width) {
      lines.push(line);
      line = hang;
    }
    line += line === first || line === hang ? word : ` ${word}`;
  }
  lines.push(line);
  return lines.map((l) => l.trimEnd());
}

/** The numbers of a run. A claim is checkable when the code settled it: it is true or false. */
export function tally(result) {
  const all = result.notes.flatMap((n) => n.statements);
  const count = (test) => all.filter(test).length;
  const t = {
    statements: all.length,
    true: count((s) => s.verdict === "true"),
    false: count((s) => s.verdict === "false"),
    unsure: count((s) => s.verdict === "unsure" && !s.dropped),
    dropped: count((s) => s.dropped),
    unanswered: count((s) => s.verdict === "unanswered"),
  };
  return { ...t, checkable: t.true + t.false };
}

/** The line every run ends with. */
export function headline(result) {
  const t = tally(result);
  return `${t.false} of ${t.checkable} checkable claims false`;
}

/** The places of a verdict's evidence, one per file, with that file's lines together: `a.ts:3,6`. */
export function places(evidence) {
  const byPath = new Map();
  for (const place of evidence.split(", ")) {
    const [, path, line] = place.match(/^(.+?)(?::(\d+(?:-\d+)?))?$/);
    byPath.set(path, [...(byPath.get(path) ?? []), ...(line ? [line] : [])]);
  }
  return [...byPath].map(([path, lines]) => (lines.length ? `${path}:${lines.join(",")}` : path));
}

const falseClaims = (result) => result.notes.flatMap((n) => n.statements.filter((s) => s.verdict === "false").map((s) => ({ ...s, path: n.path })));

function judgedBy(result) {
  const ids = (result.models ?? []).filter((m) => m !== result.model);
  return ids.length ? `${result.model} (${ids.join(", ")})` : result.model;
}

/** What the run read and what it left, so nobody takes the count for the whole repository. Each sentence comes as its lead and its text. */
function coverage(result) {
  const out = [];
  if (result.notes.length) out.push([`Read ${plural(result.notes.length, "note")}: `, result.notes.map((n) => n.path).join(", ")]);
  if (result.unread.length) {
    const shown = result.unread.slice(0, 3).map((n) => n.path).join(", ");
    const more = result.unread.length > 3 ? `, and ${result.unread.length - 3} more` : "";
    out.push(["Not read: ", `${shown}${more}.`]);
    out.push(["", `A run makes at most ${plural(result.limit, "agent call")}, to stay cheap. Name the notes you want read, or pass --all.`]);
  }
  if (result.dirty) out.push(["", "It read the last commit. Your uncommitted changes are not in it."]);
  return out;
}

const wrapped = (sentences) => sentences.flatMap(([lead, text]) => wrap(text, lead));

/** What the count leaves out, each with its reason. */
function notCounted(t, result) {
  const parts = [];
  if (t.unsure) parts.push(`${t.unsure} that the code alone could not settle`);
  if (t.dropped) parts.push(`${t.dropped} whose evidence did not open`);
  if (t.unanswered) parts.push(`${t.unanswered} that got no answer`);
  if (!parts.length) return [];
  const out = wrap(`Not counted: ${parts.join(", ")}.`);
  const error = result.notes.flatMap((n) => n.statements).find((s) => s.error)?.error;
  if (t.unanswered) out.push(...wrap(error ? `An agent call failed (${error}). Run it again to ask once more.` : "Run it again to ask once more."));
  return out;
}

/** The words after the findings: how to take them. */
function closing(result, t) {
  if (!result.notes.length) {
    return ["It found no notes to check in this commit. It looks for CLAUDE.md, AGENTS.md and other agent files, then the README and the notes under docs/."];
  }
  if (!t.checkable && t.unanswered) {
    return ["The check did not finish, so there is no count yet."];
  }
  if (!t.checkable) {
    return ["These notes make no claim that the code can settle, so there is nothing to count. That is usual for notes that hold advice and reasons."];
  }
  if (!t.false) {
    const unread = result.unread.length ? ` It says nothing about the ${plural(result.unread.length, "note")} it did not read.` : "";
    return [`No claim it checked is false. That holds for the notes it read, at this commit.${unread}`];
  }
  return [
    "Before you change a note, open the code line beside it. Each verdict is one model's reading of your code, and it can be wrong.",
    "Where it is right, the note was most likely true on the day it was written. The code moved on and nothing told the note. An agent cannot see that. It believes every line it reads, so a false line costs more than a missing one. Fix the line, or delete it.",
  ];
}

/** What the run spent. The dollar figure is the price of the same usage on an API key; a subscription pays it from its limits. */
function spent(result) {
  if (!result.calls) return [];
  const minutes = Math.floor(result.seconds / 60);
  const time = minutes ? `${minutes} min ${Math.round(result.seconds % 60)} s` : `${Math.round(result.seconds)} s`;
  const out = [`This run: ${plural(result.calls, "agent call")}, ${time}.`];
  if (result.cost) out.push(...wrap(`On an API key that usage costs about $${result.cost.toFixed(2)}. On a subscription it counts against your usage limits, with no extra charge.`));
  return out;
}

/** What a run would read, for `--dry-run`: each note with its statements, the agent calls they pack into, and what the cap leaves out. */
export function preview({ repo, commit, model, limit, calls, read, unread }) {
  const out = [`claim-check: ${repo} at ${commit}`, ""];
  if (!read.length) out.push(...closing({ notes: [] }, {}).flatMap((p) => wrap(p)));
  else {
    out.push(`A run would read ${plural(read.length, "note")} in ${plural(calls, "agent call")}, on ${model}:`, "");
    const width = Math.min(60, Math.max(...read.map((n) => n.path.length)));
    for (const n of read) out.push(`  ${n.path.padEnd(width)}  ${plural(n.statements, "statement").padStart(15)}`);
    if (unread.length) out.push("", ...wrapped(coverage({ notes: [], unread, limit })));
  }
  return `${out.join("\n")}\n`;
}

/** The report for a terminal. */
export function terminal(result) {
  const t = tally(result);
  const found = falseClaims(result);
  const out = [`claim-check: ${result.repo} at ${result.commit}, judged by ${judgedBy(result)}`, "", ...wrapped(coverage(result))];

  if (found.length) {
    out.push("", `${plural(found.length, "place")} where the note and the code disagree:`);
    for (const s of found) {
      out.push("", `${s.path}:${s.line}`);
      out.push(...wrap(clip(s.text), "  The note says:  "));
      out.push(...wrap(s.says, "  The code says:  "));
      places(s.evidence).forEach((place, n) => out.push(`${n ? "                  " : "  See:            "}${place}`));
    }
  }

  out.push("");
  for (const paragraph of closing(result, t)) out.push(...wrap(paragraph), "");

  if (t.statements) {
    out.push(...wrap(`${plural(t.statements, "statement")} read. ${t.checkable} make a claim the code can settle: ${t.true} true, ${t.false} false.`));
    out.push(...notCounted(t, result));
  }
  out.push(...spent(result), "", headline(result));
  return `${out.join("\n").replace(/\n{3,}/g, "\n\n")}\n`;
}

const tick = (s) => `\`${s.replaceAll("`", "")}\``;

/** The report as a Markdown file: the terminal's content, and every claim it judged, so a reader can check the checker. */
export function markdown(result) {
  const t = tally(result);
  const found = falseClaims(result);
  const out = [`# claim-check: ${result.repo} at ${result.commit}`, "", `**${headline(result)}**`, "", `Judged by ${judgedBy(result)} on ${result.date}.`, "", ...coverage(result).flatMap(([lead, text]) => [`${lead}${text}`, ""])];

  if (found.length) {
    out.push("## Where the note and the code disagree", "");
    for (const s of found) out.push(`**${s.path}:${s.line}**`, "", `- The note says: ${clip(s.text)}`, `- The code says: ${s.says}`, `- See: ${places(s.evidence).map(tick).join(", ")}`, "");
  }

  out.push("## How to take this", "", ...closing(result, t).flatMap((p) => [p, ""]));

  if (t.statements) {
    out.push("## The count", "", `${plural(t.statements, "statement")} read. ${t.checkable} make a claim the code can settle: ${t.true} true, ${t.false} false.`, "");
    const left = notCounted(t, result).map((l) => l.trim()).join(" ");
    if (left) out.push(left, "");
  }

  const list = (title, test, tail) => {
    const rows = result.notes.flatMap((n) => n.statements.filter(test).map((s) => `- ${n.path}:${s.line}: ${clip(s.text, 160)}${tail(s)}`));
    if (rows.length) out.push(`## ${title}`, "", ...rows, "");
  };
  list("Claims it found true", (s) => s.verdict === "true", (s) => ` (${places(s.evidence).map(tick).join(", ")})`);
  list("Claims it could not settle", (s) => s.verdict === "unsure", (s) => (s.dropped ? ` (it said ${s.dropped}, but its evidence did not open)` : ""));
  list("Statements that got no answer", (s) => s.verdict === "unanswered", () => "");
  if (result.unread.length) out.push("## Notes not read", "", ...result.unread.map((n) => `- ${n.path}`), "");
  return `${out.join("\n").replace(/\n{3,}/g, "\n\n").trimEnd()}\n`;
}

/** The three answers two runs can agree on: true, false, or not counted. */
const klass = (s) => (s?.verdict === "true" || s?.verdict === "false" ? s.verdict : "not counted");

/**
 * How far two runs on one commit agree. A verdict is a true or a false. The
 * share is taken over the statements both runs settled; the statements only
 * one run settled are counted beside it, because they move M and not the
 * verdicts. Throws when the runs did not read the same statements.
 */
export function compare(a, b) {
  if (a.commit !== b.commit) throw new Error(`These runs read different commits (${a.commit} and ${b.commit}), so their verdicts cannot be compared.`);
  const index = (r) => new Map(r.notes.flatMap((n) => n.statements.map((s) => [`${n.path}\0${s.id}`, { ...s, path: n.path }])));
  const [ia, ib] = [index(a), index(b)];
  const shared = [...ia.keys()].filter((k) => ib.has(k));
  if (shared.some((k) => ia.get(k).text !== ib.get(k).text)) throw new Error("These runs did not cut the notes the same way, so their verdicts cannot be compared. Run both with the same version of claim-check.");
  const counted = (k) => [ia, ib].filter((i) => klass(i.get(k)) !== "not counted").length;
  const both = shared.filter((k) => counted(k) === 2);
  const one = shared.filter((k) => counted(k) === 1);
  const differ = both.filter((k) => klass(ia.get(k)) !== klass(ib.get(k)));
  const same = both.length - differ.length;
  const share = both.length ? (100 * same) / both.length : 100;
  const strict = both.length + one.length ? (100 * same) / (both.length + one.length) : 100;

  const out = [`First run:  ${headline(a)}`, `Second run: ${headline(b)}`, ""];
  const only = ia.size + ib.size - 2 * shared.length;
  if (only) out.push(...wrap(`${plural(only, "statement")} belong to a note that only one run read; they are left out here.`), "");
  out.push(`Both runs settled ${plural(both.length, "statement")}, and gave the same verdict on ${same} of them.`);
  if (one.length) {
    out.push(...wrap(`${plural(one.length, "more statement")} ${one.length === 1 ? "was" : "were"} settled by one run only: the other was unsure, or saw no claim. That moves the count, not the verdicts. With those taken as differences, the runs agree on ${strict.toFixed(1)}%.`));
  }
  if (differ.length) {
    out.push("", "Where the verdicts differ:");
    for (const k of differ) {
      const [x, y] = [ia.get(k), ib.get(k)];
      out.push("", `${x.path}:${x.line}`, ...wrap(clip(x.text, 200), "  The note says:  "), `  First run:      ${klass(x)}`, `  Second run:     ${klass(y)}`);
    }
  }
  out.push("", `${share.toFixed(1)}% of verdicts agree`);
  return { text: `${out.join("\n")}\n`, both: both.length, same, one: one.length, share, strict };
}
