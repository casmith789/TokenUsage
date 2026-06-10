# Token Usage

A small local dashboard for reviewing daily coding-agent token usage and current plan-limit pacing.

It runs a zero-dependency Node server, calls `ccusage daily --json` for daily usage totals, and reads local CLI state to show current Codex and Claude Code limit windows.

## Features

- Daily token and cost summary from `ccusage`
- Per-day bar chart and model breakdowns
- Codex 5-hour and weekly usage from local Codex session logs
- Claude Code 5-hour and weekly usage from the local Claude Code OAuth session
- Even-pace markers for plan windows, so you can see whether current usage is ahead or behind pace

## Privacy And Safety

This tool is intended to run locally on your own machine.

It reads local usage/session data from:

- `~/.codex/sessions`
- `~/.claude/.credentials.json`

The Claude access token is used only server-side for the live usage request and is not sent to the browser. The dashboard responses can still reveal private usage and plan information, so do not expose this server on the public internet or deploy it without adding authentication and reviewing the data it returns.

## Requirements

- Node.js 18 or newer
- `npx` available on your PATH
- `ccusage`, invoked through `npx ccusage daily --json`
- Optional: local Codex and Claude Code CLI sessions if you want live plan-limit cards

## Usage

```powershell
npm start
```

Then open:

```text
http://localhost:4317
```

You can override the port:

```powershell
$env:PORT=5000
npm start
```

## Notes

- If Codex limit data is missing, run Codex once so recent session logs include rate-limit snapshots.
- If Claude Code limit data is missing or expired, run `claude` and log in again.
- `ccusage` is executed fresh for each usage refresh.

## License

MIT
