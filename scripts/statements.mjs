/**
 * Cuts a note into statements, the units the audit counts. The tool does the
 * cutting, not the model, so every statement has an exact place and exact
 * words, and two runs on one commit judge the same list.
 *
 * A statement is one sentence of a paragraph or of a list item, one table
 * row, one line of a shell block (or of a block with no language, which is
 * most often commands or a file tree), or one whole block of other code.
 * Headings, front matter and HTML comments are context and get no number.
 */

/** @typedef {{ id: number, line: number, at: number, text: string }} Statement */

const FENCE = /^\s*(`{3,}|~{3,})\s*([^\s`]*)/;
const LINEWISE = /^(|sh|bash|shell|zsh|fish|console|terminal|shellsession|shell-session|powershell|pwsh|ps1|cmd|bat|text|txt|plain|plaintext|tree)$/i;
const HEADING = /^ {0,3}#{1,6}(\s|$)/;
const RULE = /^ {0,3}([-*_])( *\1){2,} *$/;
const UNDERLINE = /^ {0,3}(=+|-+) *$/;
const TABLE_RULE = /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/;
const ITEM = /^(\s*)(?:[-*+]|\d+[.)])\s+(?:\[[ xX]\]\s+)?/;
const QUOTE = /^\s*(?:>\s?)+/;
const ABBREVIATION = /(?:^|[\s(])(?:e\.g|i\.e|vs|cf|approx|incl|esp)$/i;
const OPENS_A_SENTENCE = /[A-Z0-9`[*_"'“(]/;

const hasWords = (s) => (s.match(/[\p{L}\p{N}]/gu) ?? []).length >= 2;
const squeeze = (s) => s.replace(/\s+/g, " ").trim();

/**
 * Where each sentence of a block starts, as offsets into its text. A sentence
 * ends at `.`, `!` or `?` followed by white space and something that opens a
 * sentence. A dot inside a code span or after an abbreviation ends nothing,
 * and neither does one that would leave a sentence of no words.
 */
export function sentenceStarts(text) {
  const starts = [0];
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === "`") {
      const run = text.slice(i).match(/^`+/)[0];
      const close = text.indexOf(run, i + run.length);
      i = close < 0 ? i + run.length - 1 : close + run.length - 1;
      continue;
    }
    if (c !== "." && c !== "!" && c !== "?") continue;
    const rest = text.slice(i + 1).match(/^[)"'”’*_\]]*(\s+)(\S)/);
    if (!rest || !OPENS_A_SENTENCE.test(rest[2])) continue;
    const from = starts[starts.length - 1];
    const sentence = text.slice(from, i);
    if (c === "." && ABBREVIATION.test(sentence)) continue;
    if (!hasWords(sentence)) continue;
    starts.push(i + rest[0].length);
  }
  return starts;
}

/**
 * The statements of a note, in order, numbered from 1. `at` is the offset
 * where the statement starts in the note's text, `line` its 1-based line.
 * @returns {Statement[]}
 */
export function statements(document) {
  const lines = document.split("\n");
  const offsets = [];
  for (let i = 0, at = 0; i < lines.length; at += lines[i++].length + 1) offsets.push(at);

  /** @type {Omit<Statement, "id">[]} */
  const out = [];
  const push = (line, at, text) => {
    if (hasWords(text)) out.push({ line: line + 1, at, text: squeeze(text) });
  };

  /** The open paragraph or list item: its content, line by line. */
  let block = [];
  const flush = () => {
    if (!block.length) return;
    const text = block.map((p) => p.text).join("\n");
    const starts = sentenceStarts(text);
    const piece = (offset) => {
      let seen = 0;
      for (const p of block) {
        if (offset <= seen + p.text.length) return { line: p.line, at: p.at + (offset - seen) };
        seen += p.text.length + 1;
      }
      const last = block[block.length - 1];
      return { line: last.line, at: last.at + last.text.length };
    };
    starts.forEach((from, n) => {
      const sentence = text.slice(from, starts[n + 1] ?? text.length);
      const lead = sentence.length - sentence.trimStart().length;
      const { line, at } = piece(from + lead);
      push(line, at, sentence);
    });
    block = [];
  };

  let i = 0;
  if (lines[0]?.trim() === "---") {
    const end = lines.findIndex((l, n) => n > 0 && /^(---|\.\.\.)\s*$/.test(l));
    if (end > 0) i = end + 1;
  }

  for (; i < lines.length; i++) {
    const line = lines[i];
    const at = offsets[i];

    const fence = line.match(FENCE);
    if (fence) {
      flush();
      const [, marker, language] = fence;
      const closes = (l) => new RegExp(`^\\s*${marker[0]}{${marker.length},}\\s*$`).test(l);
      const first = i + 1;
      let last = first;
      while (last < lines.length && !closes(lines[last])) last++;
      const body = lines.slice(first, last);
      if (LINEWISE.test(language)) {
        body.forEach((l, n) => {
          if (!/^\s*#/.test(l)) push(first + n, offsets[first + n] + (l.length - l.trimStart().length), l);
        });
      } else {
        const lead = body.findIndex((l) => l.trim());
        if (lead >= 0) push(first + lead, offsets[first + lead], body.join("\n"));
      }
      i = last;
      continue;
    }

    if (/^\s*<!--/.test(line)) {
      flush();
      while (i < lines.length && !lines[i].includes("-->")) i++;
      continue;
    }

    if (!line.trim() || HEADING.test(line)) {
      flush();
      continue;
    }

    if (UNDERLINE.test(line) && block.length === 1) {
      block = [];
      continue;
    }

    if (RULE.test(line)) {
      flush();
      continue;
    }

    if (/^\s*\|/.test(line)) {
      flush();
      const isHeader = TABLE_RULE.test(lines[i + 1] ?? "") && (lines[i + 1] ?? "").includes("-");
      if (!TABLE_RULE.test(line) && !isHeader) push(i, at + (line.length - line.trimStart().length), line.replace(/^\s*\||\|\s*$/g, "").replace(/\s*\|\s*/g, " | "));
      continue;
    }

    const item = line.match(ITEM);
    if (item) flush();
    const lead = (item ?? line.match(QUOTE) ?? line.match(/^\s*/))[0].length;
    block.push({ line: i, at: at + lead, text: line.slice(lead) });
  }
  flush();

  return out.map((s, n) => ({ id: n + 1, ...s }));
}

export const mark = (id) => `⟦${id}⟧ `;

/**
 * The note with a mark written before each statement: its number plus `base`,
 * so that the marks of several notes in one agent call never collide. A mark
 * holds no line break, so every line keeps its number.
 */
export function annotate(document, list, base = 0) {
  let out = document;
  for (const s of [...list].sort((a, b) => b.at - a.at)) out = out.slice(0, s.at) + mark(base + s.id) + out.slice(s.at);
  return out;
}

/** A long note goes to the agent in parts of this size, so it tests every statement and not a sample. */
export const PART_BYTES = 8 * 1024;

const bytes = (s) => Buffer.byteLength(s, "utf8");

/** How good a cut before line `k` is: 2 before a heading, 1 before a list item or a paragraph, 0 inside one. */
function cutRank(lines, k) {
  if (/^#{1,6} /.test(lines[k])) return 2;
  if (/^(⟦\d+⟧ )?([-*+] |\d+\. )/.test(lines[k].trimStart())) return 1;
  return k > 0 && lines[k - 1].trim() === "" && lines[k].trim() !== "" ? 1 : 0;
}

/**
 * Splits a text into parts of at most `max` bytes at line ends. Each part ends
 * at the best cut in its second half: before a heading, else before a list
 * item or a paragraph. A single longer line is a part of its own.
 * @returns {{ text: string, from: number, to: number }[]}
 */
export function split(text, max = PART_BYTES) {
  const lines = text.split("\n");
  if (bytes(text) <= max) return [{ text, from: 1, to: lines.length }];
  const parts = [];
  let start = 0;
  while (start < lines.length) {
    let end = start + 1;
    let size = bytes(lines[start]) + 1;
    while (end < lines.length && size + bytes(lines[end]) + 1 <= max) size += bytes(lines[end++]) + 1;
    if (end < lines.length) {
      let best = end;
      let rank = cutRank(lines, end);
      for (let k = end - 1, before = size - bytes(lines[k]) - 1; k > start && before >= max / 2 && rank < 2; before -= bytes(lines[--k]) + 1) {
        const r = cutRank(lines, k);
        if (r > rank) [best, rank] = [k, r];
      }
      end = best;
    }
    parts.push({ text: lines.slice(start, end).join("\n"), from: start + 1, to: end });
    start = end;
  }
  return parts;
}

/**
 * A note ready for the agent: its statements, and its marked text in parts,
 * each with the marks of the statements that start in it. A statement's mark
 * is its number plus `base`. A part that holds no statement is left out.
 */
export function prepare(document, max = PART_BYTES, base = 0) {
  const list = statements(document);
  const parts = split(annotate(document, list, base), max)
    .map((p) => ({ ...p, marks: list.filter((s) => s.line >= p.from && s.line <= p.to).map((s) => base + s.id) }))
    .filter((p) => p.marks.length);
  return { statements: list, parts, base };
}
