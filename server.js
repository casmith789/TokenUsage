import { createServer } from "node:http";
import { readFile, readdir, stat } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { homedir } from "node:os";
import { spawn } from "node:child_process";

const __dirname = dirname(fileURLToPath(import.meta.url));
const PORT = process.env.PORT || 4317;

/**
 * Run `ccusage daily --json` and return the parsed object.
 * `ccusage daily` already aggregates every detected coding-agent CLI
 * (Codex, Claude Code, Gemini, Copilot, ...) grouped by date.
 */
function runCcusage() {
  return new Promise((resolve, reject) => {
    // On Windows the npx executable is npx.cmd; shell:true lets us call it by name.
    const child = spawn("npx", ["ccusage", "daily", "--json"], {
      shell: true,
      windowsHide: true,
      cwd: __dirname,
    });

    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (d) => (stdout += d));
    child.stderr.on("data", (d) => (stderr += d));
    child.on("error", reject);
    child.on("close", () => {
      // ccusage may exit non-zero on benign conditions; trust valid JSON instead.
      const start = stdout.indexOf("{");
      if (start === -1) {
        reject(new Error(stderr.trim() || "ccusage produced no JSON output."));
        return;
      }
      try {
        resolve(JSON.parse(stdout.slice(start)));
      } catch (err) {
        reject(new Error(`Failed to parse ccusage output: ${err.message}`));
      }
    });
  });
}

/** Recursively find a `rate_limits` object anywhere inside a parsed JSON value. */
function findRateLimits(obj) {
  if (!obj || typeof obj !== "object") return null;
  if (obj.rate_limits && typeof obj.rate_limits === "object") return obj.rate_limits;
  for (const key of Object.keys(obj)) {
    const found = findRateLimits(obj[key]);
    if (found) return found;
  }
  return null;
}

/**
 * Codex writes a `rate_limits` snapshot into its session rollout files
 * (~/.codex/sessions/YYYY/MM/DD/rollout-*.jsonl) on each turn. We read the
 * most recent snapshot to get the live 5-hour (primary) and weekly (secondary)
 * quota usage. No auth needed — this is the same data Codex shows in its TUI.
 */
async function readCodexLimits() {
  const base = join(homedir(), ".codex", "sessions");
  let entries;
  try {
    entries = await readdir(base, { recursive: true });
  } catch {
    return { id: "codex", label: "Codex", available: false, note: "No Codex session logs found at ~/.codex/sessions." };
  }

  const files = entries
    .filter((e) => e.endsWith(".jsonl") && e.includes("rollout-"))
    .map((e) => join(base, e));
  if (!files.length) {
    return { id: "codex", label: "Codex", available: false, note: "No Codex session logs found." };
  }

  const withTimes = await Promise.all(
    files.map(async (f) => {
      try { return { f, m: (await stat(f)).mtimeMs }; }
      catch { return { f, m: 0 }; }
    })
  );
  withTimes.sort((a, b) => b.m - a.m);

  // Scan the newest few sessions until we find a rate_limits snapshot.
  for (const { f } of withTimes.slice(0, 8)) {
    let text;
    try { text = await readFile(f, "utf8"); } catch { continue; }
    let latest = null;
    for (const line of text.split("\n")) {
      if (!line.includes("rate_limits")) continue;
      try {
        const rl = findRateLimits(JSON.parse(line));
        if (rl) latest = rl;
      } catch { /* skip malformed line */ }
    }
    if (latest) {
      const win = (slot, label) => {
        if (!slot || typeof slot.used_percent !== "number") return null;
        return {
          label,
          usedPercent: slot.used_percent,
          leftPercent: Math.max(0, 100 - slot.used_percent),
          windowMinutes: slot.window_minutes ?? null,
          resetsAt: slot.resets_at ? new Date(slot.resets_at * 1000).toISOString() : null,
        };
      };
      return {
        id: "codex",
        label: "Codex",
        available: true,
        plan: latest.plan_type || null,
        source: "~/.codex session logs",
        windows: [win(latest.primary, "5-hour"), win(latest.secondary, "Weekly")].filter(Boolean),
      };
    }
  }
  return { id: "codex", label: "Codex", available: false, note: "No rate-limit snapshot in recent Codex sessions yet — run Codex once." };
}

const CLAUDE_UA = "claude-code/2.1.168";
const CLAUDE_TTL = 5 * 60 * 1000; // endpoint is aggressively rate-limited (>=180s); cache 5 min.
let claudeCache = { at: 0, value: null };

/**
 * Claude's 5-hour / weekly limits come only from a live authenticated call to
 * api.anthropic.com/api/oauth/usage. We read the OAuth token the standalone
 * Claude Code CLI writes to ~/.claude/.credentials.json, then cache the result
 * to stay well under the endpoint's rate limit. The token never leaves this process.
 */
async function readClaudeLimits() {
  if (claudeCache.value && Date.now() - claudeCache.at < CLAUDE_TTL) return claudeCache.value;

  let token, plan = null;
  try {
    const creds = JSON.parse(await readFile(join(homedir(), ".claude", ".credentials.json"), "utf8"));
    const oauth = creds.claudeAiOauth || {};
    token = oauth.accessToken;
    plan = oauth.subscriptionType || null;
  } catch {
    return { id: "claude", label: "Claude", available: false, note: "No standalone Claude Code login found. Run `claude` and log in." };
  }
  if (!token) {
    return { id: "claude", label: "Claude", available: false, note: "Claude credentials found but no access token — run `claude` to re-authenticate." };
  }

  try {
    const resp = await fetch("https://api.anthropic.com/api/oauth/usage", {
      headers: {
        Authorization: `Bearer ${token}`,
        "anthropic-beta": "oauth-2025-04-20",
        "User-Agent": CLAUDE_UA,
        "Content-Type": "application/json",
      },
    });
    if (!resp.ok) {
      // Transient — don't cache, so the next refresh retries.
      const note = resp.status === 401
        ? "Claude token expired — run `claude` once to refresh it."
        : resp.status === 429
        ? "Claude usage endpoint is rate-limited right now — try again in a few minutes."
        : `Claude usage request failed (HTTP ${resp.status}).`;
      return { id: "claude", label: "Claude", available: false, note };
    }
    const u = await resp.json();
    const win = (slot, label, windowMinutes) => {
      if (!slot || typeof slot.utilization !== "number") return null;
      return {
        label,
        usedPercent: slot.utilization,
        leftPercent: Math.max(0, 100 - slot.utilization),
        windowMinutes,
        resetsAt: slot.resets_at || null,
      };
    };
    const value = {
      id: "claude",
      label: "Claude",
      available: true,
      plan,
      source: "api.anthropic.com/oauth/usage",
      windows: [win(u.five_hour, "5-hour", 300), win(u.seven_day, "Weekly", 10080)].filter(Boolean),
    };
    claudeCache = { at: Date.now(), value };
    return value;
  } catch (err) {
    return { id: "claude", label: "Claude", available: false, note: `Could not reach Claude usage endpoint: ${err.message}` };
  }
}

const TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
};

async function serveStatic(res, file) {
  try {
    const ext = file.slice(file.lastIndexOf("."));
    const body = await readFile(join(__dirname, "public", file));
    res.writeHead(200, { "content-type": TYPES[ext] || "application/octet-stream" });
    res.end(body);
  } catch {
    res.writeHead(404, { "content-type": "text/plain" });
    res.end("Not found");
  }
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host}`);

  if (url.pathname === "/api/usage") {
    try {
      const data = await runCcusage();
      res.writeHead(200, {
        "content-type": "application/json; charset=utf-8",
        "cache-control": "no-store",
      });
      res.end(JSON.stringify({ ...data, fetchedAt: new Date().toISOString() }));
    } catch (err) {
      res.writeHead(500, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: err.message }));
    }
    return;
  }

  if (url.pathname === "/api/limits") {
    try {
      const [codex, claude] = await Promise.all([readCodexLimits(), readClaudeLimits()]);
      res.writeHead(200, {
        "content-type": "application/json; charset=utf-8",
        "cache-control": "no-store",
      });
      res.end(JSON.stringify({ providers: [codex, claude], fetchedAt: new Date().toISOString() }));
    } catch (err) {
      res.writeHead(500, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: err.message }));
    }
    return;
  }

  if (url.pathname === "/" || url.pathname === "/index.html") {
    await serveStatic(res, "index.html");
    return;
  }

  await serveStatic(res, url.pathname.replace(/^\/+/, ""));
});

server.listen(PORT, () => {
  console.log(`Token usage dashboard running at http://localhost:${PORT}`);
});
