import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { annotate, prepare, statements } from "../scripts/statements.mjs";

const texts = (document) => statements(document).map((s) => s.text);

describe("cutting a note into statements", () => {
  it("makes each sentence of a paragraph one statement, with the line it starts on", () => {
    const list = statements("The app listens on port 4000. It reads `config/app.json`\nat start. Jobs go to Redis!\n\nA second paragraph.\n");
    assert.deepEqual(list.map((s) => [s.id, s.line, s.text]), [
      [1, 1, "The app listens on port 4000."],
      [2, 1, "It reads `config/app.json` at start."],
      [3, 2, "Jobs go to Redis!"],
      [4, 4, "A second paragraph."],
    ]);
  });

  it("never ends a sentence inside a code span, after an abbreviation, or before a small letter", () => {
    assert.deepEqual(texts("Run `make dev. Then` twice. Use a driver, e.g. `redis`, for it. The v2. api is next.\n"), [
      "Run `make dev. Then` twice.",
      "Use a driver, e.g. `redis`, for it.",
      "The v2. api is next.",
    ]);
  });

  it("cuts a list item into its sentences and leaves its marker, checkbox and quote sign out", () => {
    assert.deepEqual(texts("- **Queue**: jobs go to Redis. Workers read `runs` first.\n  They never read `builds`.\n1. [x] Install it.\n> Quoted fact.\n"), [
      "**Queue**: jobs go to Redis.",
      "Workers read `runs` first.",
      "They never read `builds`.",
      "Install it.",
      "Quoted fact.",
    ]);
  });

  it("gives a heading, front matter, an HTML comment and a rule no number", () => {
    assert.deepEqual(texts("---\nglobs: src/**\n---\n# Title here\n\nTitle two\n=========\n\n<!-- a hidden\nremark -->\n\n---\n\nOne fact.\n"), ["One fact."]);
  });

  it("makes each table row a statement, but not the header or the rule under it", () => {
    assert.deepEqual(texts("| Path | What |\n|---|---|\n| `api/` | The backend |\n| `web/` | The site |\n"), ["`api/` | The backend", "`web/` | The site"]);
  });

  it("makes each line of a shell block or an unnamed block a statement, comments aside, and any other code block one statement", () => {
    const list = statements("```bash\n# start it\nnpm run dev\n\nnpm test\n```\n\n```\nsrc/\n  app.ts\n```\n\n```json\n{\n  \"port\": 4000\n}\n```\n");
    assert.deepEqual(list.map((s) => [s.line, s.text]), [
      [3, "npm run dev"],
      [5, "npm test"],
      [9, "src/"],
      [10, "app.ts"],
      [14, '{ "port": 4000 }'],
    ]);
  });

  it("reads a fence inside a list item, and one that never closes", () => {
    assert.deepEqual(texts("- Start it:\n  ```sh\n  make dev\n  ```\n- Done.\n\n```sh\nmake test\n"), ["Start it:", "make dev", "Done.", "make test"]);
  });

  it("writes each number before its statement and keeps every line where it was", () => {
    const document = "# Notes\n\nPort 4000 it is. Run `npm test` first.\n\n- Be brief.\n\n```sh\nnpm run dev\n```\n";
    const marked = annotate(document, statements(document));
    assert.equal(marked, "# Notes\n\n⟦1⟧ Port 4000 it is. ⟦2⟧ Run `npm test` first.\n\n- ⟦3⟧ Be brief.\n\n```sh\n⟦4⟧ npm run dev\n```\n");
    assert.equal(marked.split("\n").length, document.split("\n").length);
  });

  it("sends a long note in parts cut at headings, each statement in exactly one part", () => {
    const section = (n) => `## Section ${n}\n\n${Array.from({ length: 12 }, (_, k) => `Fact ${n}.${k} is about \`file${k}.ts\` and nothing else at all.`).join("\n\n")}\n\n`;
    const { statements: list, parts } = prepare(Array.from({ length: 6 }, (_, n) => section(n)).join(""), 1024);
    assert.ok(parts.length > 3);
    assert.deepEqual(parts.flatMap((p) => p.marks), list.map((s) => s.id));
    for (const p of parts.slice(1)) assert.match(p.text, /^## Section|^⟦\d+⟧ Fact/);
    for (const p of parts) assert.ok(Buffer.byteLength(p.text) <= 1024);
  });

  it("starts a note's marks after a base, so the notes of one agent call never share a mark", () => {
    const { statements: list, parts } = prepare("Port 4000 it is. Run `npm test` first.\n", 8192, 40);
    assert.deepEqual(list.map((s) => s.id), [1, 2]);
    assert.deepEqual(parts[0].marks, [41, 42]);
    assert.equal(parts[0].text, "⟦41⟧ Port 4000 it is. ⟦42⟧ Run `npm test` first.\n");
  });

  it("gives a note with no words no statements and no parts", () => {
    assert.deepEqual(prepare("# Only a title\n\n---\n").parts, []);
  });
});
