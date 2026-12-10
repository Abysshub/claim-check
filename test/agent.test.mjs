import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { describe, it } from "node:test";

import { agentEnv, claudeAgent, Stop } from "../scripts/agent.mjs";

/** Puts a fake `claude` first on the PATH for one call. It records its arguments, its input and its environment, then runs `script`. */
async function withClaude(script, call) {
  const bin = mkdtempSync(join(tmpdir(), "claim-check-bin-"));
  writeFileSync(join(bin, "claude"), `#!/bin/sh\nprintf '%s\\n' "$@" > "${bin}/args"\ncat > "${bin}/input"\nenv > "${bin}/env"\n${script}\n`);
  chmodSync(join(bin, "claude"), 0o755);
  const before = { ...process.env };
  process.env.PATH = `${bin}${delimiter}${process.env.PATH}`;
  try {
    return await call(bin);
  } finally {
    process.env.PATH = before.PATH;
    for (const k of Object.keys(process.env)) if (!(k in before)) delete process.env[k];
  }
}

const job = { room: tmpdir(), prompt: "Check this note." };

describe("the Claude Code agent", () => {
  it("runs clean, read-only and confined to the room, on the named model, and returns the answer with its cost and model", async () => {
    await withClaude(`echo '{"is_error": false, "result": "the answer", "total_cost_usd": 0.5, "modelUsage": {"model-9": {}}}'`, async (bin) => {
      process.env.CLAUDE_CODE_SESSION_ID = "the parent session";
      process.env.CLAUDECODE = "1";
      process.env.CLAUDE_CODE_OAUTH_TOKEN = "the login";
      const reply = await claudeAgent({ model: "opus", maxTurns: 40 })(job);
      assert.deepEqual(reply, { text: "the answer", cost: 0.5, models: ["model-9"] });
      const args = readFileSync(join(bin, "args"), "utf8").split("\n");
      for (const flag of ["-p", "--safe-mode", "--restricted", "--strict-mcp-config", "--disable-slash-commands", "--no-session-persistence"]) assert.ok(args.includes(flag), flag);
      assert.equal(args[args.indexOf("--model") + 1], "opus");
      assert.equal(args[args.indexOf("--max-turns") + 1], "40");
      assert.equal(args[args.indexOf("--tools") + 1], "Read,Grep,Glob");
      assert.equal(readFileSync(join(bin, "input"), "utf8"), "Check this note.");
      const env = readFileSync(join(bin, "env"), "utf8");
      assert.match(env, /^CLAUDE_CODE_OAUTH_TOKEN=the login$/m);
      assert.doesNotMatch(env, /CLAUDE_CODE_SESSION_ID|CLAUDECODE=/);
    });
  });

  it("keeps the login and the provider of the environment and drops what a Claude Code session set", () => {
    const env = agentEnv({ PATH: "/bin", ANTHROPIC_API_KEY: "k", CLAUDE_CONFIG_DIR: "/c", CLAUDE_CODE_USE_BEDROCK: "1", AWS_REGION: "r", CLAUDECODE: "1", CLAUDE_CODE_ENTRYPOINT: "cli", CLAUDE_EFFORT: "high" });
    assert.deepEqual(Object.keys(env).sort(), ["ANTHROPIC_API_KEY", "AWS_REGION", "CLAUDE_CODE_USE_BEDROCK", "CLAUDE_CONFIG_DIR", "PATH"]);
  });

  it("fails, so the call is made again, when the agent runs out of turns or gives no result", async () => {
    await withClaude(`echo '{"is_error": true, "subtype": "error_max_turns"}'; exit 1`, async () => {
      await assert.rejects(claudeAgent({ model: "opus", maxTurns: 40 })(job), (e) => !(e instanceof Stop) && /ran out of turns/.test(e.message));
    });
    await withClaude(`echo 'not json'`, async () => {
      await assert.rejects(claudeAgent({ model: "opus", maxTurns: 40 })(job), (e) => !(e instanceof Stop) && /no JSON result/.test(e.message));
    });
  });

  it("stops the run with what to do when Claude Code is too old, not signed in, or not installed", async () => {
    await withClaude(`echo "error: unknown option '--safe-mode'" >&2; exit 1`, async () => {
      await assert.rejects(claudeAgent({ model: "opus", maxTurns: 40 })(job), (e) => e instanceof Stop && /claude update/.test(e.message));
    });
    await withClaude(`echo '{"is_error": true, "result": "Invalid API key · Please run /login"}'; exit 1`, async () => {
      await assert.rejects(claudeAgent({ model: "opus", maxTurns: 40 })(job), (e) => e instanceof Stop && /not signed in/.test(e.message));
    });
    const path = process.env.PATH;
    process.env.PATH = mkdtempSync(join(tmpdir(), "claim-check-empty-"));
    try {
      await assert.rejects(claudeAgent({ model: "opus", maxTurns: 40 })(job), (e) => e instanceof Stop && /not installed/.test(e.message));
    } finally {
      process.env.PATH = path;
    }
  });
});
