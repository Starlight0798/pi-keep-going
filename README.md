# pi-keep-going

English · [简体中文](README.zh-CN.md)

Ask Pi to “implement it, add tests and run them.” If it stops at “implemented; I can add tests next”, Keep Going asks the current model whether a specific, authorized step can still be done now. It only resumes when the answer is clear. **No blind “continue” loop.**

Targets Pi **1.12.0**, Node.js **22.19+**. One TypeScript file, no extra runtime dependencies. Works in TUI and RPC; leaves print and JSON batch runs alone.

## Try it

```sh
cd ~/pi-keep-going
pi -e ./index.ts                  # this invocation only
```

In Pi, type `/keep-going` to check the status. **If `pi-auto-goal` is loaded, Keep Going stays paused** even if the other extension's internal toggle is off. When ready to switch, run `pi config` in a terminal, deselect the old extension and restart Pi. Keep its package and configuration for rollback. Don't run two continuation controllers together.

```sh
pi install ~/pi-keep-going         # optional; links the local package by path
pi remove ~/pi-keep-going          # to remove; re-enable the old extension in pi config if desired
```

Restart Pi after installing or removing. No build, `npm install`, extra API key or judge model selection required.

## One command

| Command | Effect |
| --- | --- |
| `/keep-going` | Status, count, limit and language |
| `/keep-going off` / `/keep-going on` | Disable / enable checks. Does not abort the main task; use Esc for that |
| `/keep-going limit 3` | Up to 3 continuations per new request (1–10, default 5) |
| `/keep-going lang zh` / `en` / `auto` | Simplified Chinese, English or system locale |

Enabled by default, language detected automatically. Changes apply to this extension instance and reset on reload. Arguments support completion. Pending messages and natural tool loops take priority.

## Behavior and limits

- Checks only normal text stops. Uses native `turn_end` with a `custom_message` and `continue`, not simulated keystrokes or user input. The fixed reminder grants no new authority. Free-form judge output is never injected into the conversation.
- Only a `continue` verdict with self-reported confidence ≥ 0.8 resumes work. Complete, waiting, blocked, needs input and no progress all stop. Checks have no tools and a 30-second timeout. Errors, malformed output, repeated replies and the hard cap stop the chain. Aborting, disabling checks or submitting new input invalidates an outstanding verdict.
- Tracks the initial request, user corrections and questionnaire answers in one run. Steering does not refill the budget. A standalone “continue” looks back for the nearest concrete request on the projected branch, not arbitrary old goals. Skips missing goals, image requests, requests over 12,000 characters, combined updates and answers over 4,000 characters, and declined questionnaires.
- **Extra cost:** up to one additional current-model check per eligible stop (including ordinary Q&A), plus any resumed agent work. Check usage is recorded via `pi.appendUsage`. The check also receives excerpts of up to four stage replies, the last 24 tool names and success flags, and an excerpt of the final answer. No raw tool logs, thinking or images are attached. A judge can be wrong; the cap is not a spending limit or a permissions system.

## Compatibility and verification

- `billion-context`: marks only the auxiliary check with `x-bili-passthrough: 1` to prevent compression-tool injection. Does not modify the main request. Continuations stay in one `agent_start` / `agent_settled` span. Extension notifications alone do not start a chain.
- `pi-relay-menu`: reuses Pi's model registry and authentication. With `modelMap`, **load relay-menu before Keep Going** so it sees the rewritten wire model name. Does not open relay configuration files or store credentials.
- `pi-auto-goal`: detection takes priority over `/keep-going on`. Disable any other continuation controllers manually.

```sh
npm ci --ignore-scripts
npm run check          # type check + unit tests
npm run test:rpc       # Python 3 and Pi 1.12.0 on PATH
npm run test:plugins   # also requires local packages below; fails if absent
```

The plugin suite loads `pi-rtk-optimizer` 0.9.0, `@juicesharp/rpiv-ask-user-question` 2.16.0, `pi-web-access` 0.49.0, `pi-open-tui` 0.5.1, `billion-context` 0.0.13441-pr.8386.9de5f90 and `pi-relay-menu` 0.7.0 from `~/.pi/agent/npm/node_modules`. The coexistence case also loads `pi-auto-goal` 0.7.0.

Tests use temporary homes and workspaces, fake credentials and a local Responses server with real Pi RPC. They exercise resuming into a file write, waiting, cancelling the main run or judge, steering, caps, relay aliases and yielding to the older extension. No paid model calls. They do not measure real-model accuracy, test every plugin feature, launch real delegates or verify terminal rendering.
