# Keep Going for Pi

English · [简体中文](https://github.com/Starlight0798/pi-keep-going/blob/main/README.zh-CN.md) · [MIT](https://github.com/Starlight0798/pi-keep-going/blob/main/LICENSE)

Ask Pi to “implement it, add tests and run them.” If it stops at “implemented; I can add tests next”, Keep Going asks the current model whether a specific, authorized step can still be done now. It only resumes when the answer is clear. **No blind “continue” loop.**

Targets Pi **1.12.0**, Node.js **22.19+**. One TypeScript file, no extra runtime dependencies. Works in TUI and RPC; leaves print and JSON batch runs alone.

**Disabled by default.** Use `/keep-going on` to enable automatic continuation. Once enabled, each eligible stop, including a normal answer, can cost one extra model call. Resumed work also uses your quota.

![Pi resumes after preparation, writes result.txt and stops after one continuation. Styled excerpt from a local mock-model TUI test.](https://raw.githubusercontent.com/Starlight0798/pi-keep-going/v0.5.0/docs/preview.png)

## Try or install

Use the full scoped name. The unscoped `pi-keep-going` is a different package. If switching from the local checkout, remove the old path with `pi remove ~/pi-keep-going` first.

```sh
pi -e npm:@starlight0798/pi-keep-going       # try once
pi install npm:@starlight0798/pi-keep-going  # install across projects
```

In Pi, type `/keep-going` to check the status. **If `pi-auto-goal` is loaded, Keep Going stays paused** even if the other extension's internal toggle is off. When ready to switch, run `pi config` in a terminal, deselect the old extension and restart Pi. Keep its package and configuration for rollback. Don't run two continuation controllers together.

```sh
pi remove npm:@starlight0798/pi-keep-going   # uninstall
```

Restart Pi after installing or removing. No build, `npm install`, extra API key or judge model selection required.

## One command

| Command | Effect |
| --- | --- |
| `/keep-going` or `/keep-going status` | Open the dashboard; plain text in RPC |
| `/keep-going off` / `/keep-going on` | Disable / enable checks. Does not abort the main task; use Esc for that |
| `/keep-going limit 3` | Up to 3 continuations per new request (1–10, default 5) |
| `/keep-going lang zh` / `en` / `auto` | Simplified Chinese, English or system locale |
| `/keep-going mode quiet` / `normal` / `verbose` | Choose notifications (default: verbose) |

Language is detected automatically. Changes apply to this extension instance and reset on reload. Arguments support completion. Pending messages and natural tool loops take priority. **The TUI footer shows only the Keep Going state.** Use `/keep-going off` or `/keep-going on` without opening the dashboard or interrupting the main task.

## Terminal controls

Open `/keep-going` and press **Enter** for settings. **↑↓** select auto-resume, limit, notifications or language. **←→** adjust, **Enter** applies, **Esc** discards edits and returns to the dashboard. **Esc** again closes it. These are the default keys. In RPC, use the commands above instead.

- **Normal:** a temporary footer shows `Keep Going · Checking 2s`. When work resumes, expect `↻ Keep Going · Continuing 1/5 · Tests remain`. A completion verdict after a continuation adds a short count. Ordinary answers finish silently.
- **Quiet:** only warnings such as failures, low confidence and caps. Checks still run and can cost money; use `off` to stop them.
- **Verbose:** show each verdict, reason, latency and known usage, including waiting and blocked outcomes.

The dashboard separates the current request's budget from session totals. Checks count attempts, including cancellations. Usage sums reported judge `totalTokens` only, not resumed agent work or a billing estimate. Counters reset on reload or session switch.

**Display and privacy:** the existing judge call supplies the explanation. We request the selected language, strip control characters and limit length. Old explanations are not translated. Reasons are model opinions, not instructions; they can be wrong or contain sensitive details. In the TUI, continuation notices, summaries and verbose verdicts are saved as Pi `custom` entries alongside the session, outside the main model context. Quiet mode omits these entries.

## Behavior and limits

- Checks only normal text stops. Uses native `turn_end` with a `custom_message` and `continue`, not simulated keystrokes or user input. The fixed reminder grants no new authority. Free-form judge output is never injected into the conversation.
- Only a `continue` verdict with self-reported confidence ≥ 0.8 resumes work. Complete, waiting, blocked, needs input, no progress and insufficient evidence (`uncertain`) all stop. If some work is blocked, only independent required work can justify resuming. Checks have no tools and a 30-second timeout. Errors, malformed output, repeated replies and the hard cap stop the chain. Aborting, disabling checks or submitting new input invalidates an outstanding verdict.
- **“Do what you recommend” vs. “only do the first item”:** recent conversation is separate from the current request. The judge uses it only to resolve references; suggestions alone grant no authority. Stage replies, corrections, questionnaire answers and tool status follow in chronological order. Later user constraints take precedence. Steering does not refill the budget. Skips a bare “continue” without a recent concrete request, missing goals, image requests, requests over 12,000 characters, combined updates and answers over 4,000 characters, and declined questionnaires.
- **Privacy and cost:** up to one additional current-model check per eligible stop (including ordinary Q&A), plus any resumed agent work. Check usage is recorded via `pi.appendUsage`. Even after a topic change, the current model may receive recent conversation on the same branch, including questionnaire answers (up to 3 user messages, 8 entries and 4,800 characters of text total). For the current run it also receives excerpts of up to four stage replies, the last 24 tool names and success flags, and an excerpt of the final answer. No raw tool logs, thinking or images are attached. Long proposals can be clipped and the judge can be wrong; the cap is not a spending limit or a permissions system.

## Compatibility and verification

- `billion-context`: marks only the auxiliary check with `x-bili-passthrough: 1` to prevent compression-tool injection. Does not modify the main request. Continuations stay in one `agent_start` / `agent_settled` span. Extension notifications alone do not start a chain.
- `pi-relay-menu`: reuses Pi's model registry and authentication. With `modelMap`, **load relay-menu before Keep Going** so it sees the rewritten wire model name. Does not open relay configuration files or store credentials.
- `pi-auto-goal`: detection takes priority over `/keep-going on`. Disable any other continuation controllers manually.

From a clone of the GitHub repository:

```sh
npm ci --ignore-scripts
npm run check          # type check + unit tests
npm run test:rpc       # Python 3 and Pi 1.12.0 on PATH
npm run test:plugins   # also requires local packages below; fails if absent
npm run test:tui       # requires tmux; light theme, fullscreen
npm run test:tui -- --with-plugins  # dark theme, regular mode, six plugins
```

The plugin suite loads `pi-rtk-optimizer` 0.9.0, `@juicesharp/rpiv-ask-user-question` 2.16.0, `pi-web-access` 0.49.0, `pi-open-tui` 0.5.1, `billion-context` 0.0.13441-pr.8386.9de5f90 and `pi-relay-menu` 0.7.0 from `~/.pi/agent/npm/node_modules`. The coexistence case also loads `pi-auto-goal` 0.7.0.

The [32 bilingual judge cases](https://github.com/Starlight0798/pi-keep-going/blob/v0.5.0/tests/judge-cases.json) include reference labels. `npm run check` verifies each outgoing snapshot and simulates its reference verdict to test routing. IDs and labels are not model inputs. This is not a model accuracy test.

Tests use temporary homes and workspaces, fake credentials and a local Responses server with real Pi RPC. They exercise accepting a previous proposal, resuming into a file write, waiting, cancelling the main run or judge, steering, caps, relay aliases and yielding to the older extension. The isolated tmux tests exercise both languages, applying and discarding settings, timer updates, transcript notices, usage and a 38-column window. No paid model calls. Tests do not measure real-model accuracy, test every plugin feature, launch real delegates or cover every terminal and theme.
