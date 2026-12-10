/**
 * The one adapter the audit calls an agent through, so the tests run the
 * whole tool with a fake agent.
 *
 * @typedef {(job: { room: string, prompt: string }) => Promise<{ text: string, cost?: number, models?: string[] }>} Agent
 */
import { spawn } from "node:child_process";

/** An error that no retry can fix: the run stops and says what to do. */
export class Stop extends Error {}

/** The flags `--safe-mode` and `--restricted` are what make the room clean. */
const TOO_OLD = "This Claude Code is too old for the clean room: it lacks --safe-mode or --restricted. Run `claude update`, then try again.";
const NOT_FOUND = "Claude Code is not installed, or `claude` is not on the PATH. Install it from https://claude.com/claude-code, sign in, then try again.";
const NO_LOGIN = "Claude Code is not signed in. Run `claude` once and sign in (or set ANTHROPIC_API_KEY), then try again.";

/** The variables of a Claude Code session that started this tool must not reach the agent; its login and provider must. */
const KEEP = /^(CLAUDE_CONFIG_DIR|CLAUDE_CODE_OAUTH_TOKEN|CLAUDE_CODE_USE_(BEDROCK|VERTEX|FOUNDRY))$/;

export function agentEnv(env = process.env) {
  return Object.fromEntries(Object.entries(env).filter(([k]) => KEEP.test(k) || !/^CLAUDE/.test(k)));
}

/**
 * Claude Code as a clean, read-only agent on the user's own login. Safe mode
 * loads no CLAUDE.md, memory, skill, plugin, hook or MCP server; restricted
 * mode ignores every settings file and confines the file tools to the room;
 * the tools are Read, Grep and Glob. The model is named, never the account's
 * default, so two runs judge with the same one.
 * @returns {Agent}
 */
export function claudeAgent({ model, maxTurns, timeout = 20 * 60 * 1000 }) {
  return async ({ room, prompt }) => {
    const out = await run("claude", [
      "-p", "--output-format", "json", "--model", model, "--max-turns", String(maxTurns),
      "--safe-mode", "--restricted",
      "--tools", "Read,Grep,Glob", "--allowedTools", "Read,Grep,Glob", "--permission-mode", "dontAsk",
      "--strict-mcp-config", "--mcp-config", '{"mcpServers":{}}',
      "--disable-slash-commands", "--no-session-persistence",
    ], room, agentEnv(), prompt, timeout);
    let answer;
    try {
      answer = JSON.parse(out);
    } catch {
      throw new Error("claude gave no JSON result");
    }
    if (answer.is_error || typeof answer.result !== "string") {
      if (/\/login|api key|authenticat/i.test(String(answer.result ?? ""))) throw new Stop(NO_LOGIN);
      throw new Error(answer.subtype === "error_max_turns" ? "the agent ran out of turns" : `claude ended with ${answer.subtype ?? "no result"}`);
    }
    return { text: answer.result, cost: Number(answer.total_cost_usd) || 0, models: Object.keys(answer.modelUsage ?? {}) };
  };
}

function run(cmd, args, cwd, env, input, timeout) {
  return new Promise((done, fail) => {
    const child = spawn(cmd, args, { cwd, env, stdio: ["pipe", "pipe", "pipe"] });
    let out = "";
    let err = "";
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      fail(new Error(`the agent gave no answer in ${Math.round(timeout / 60000)} minutes`));
    }, timeout);
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (err += d));
    child.on("error", (e) => {
      clearTimeout(timer);
      fail(e.code === "ENOENT" ? new Stop(NOT_FOUND) : e);
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      if (code === 0 || out.trim().startsWith("{")) return done(out);
      if (/unknown option|unrecognized option/i.test(err)) return fail(new Stop(TOO_OLD));
      fail(new Error(`claude exited ${code}: ${err.trim().slice(-300)}`));
    });
    child.stdin.on("error", () => {});
    child.stdin.end(input);
  });
}
