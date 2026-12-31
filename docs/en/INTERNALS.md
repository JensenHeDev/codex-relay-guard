# How it works and permissions

[Manual](README.md) · [简体中文](../zh-CN/INTERNALS.md) · [Home](../../README.en.md) · v0.13.0

## From logs to actions

1. `worker.ts` handles events and panel requests. `polling.ts` schedules scans. `monitor.ts` reconciles host windows, saves private state and publishes snapshots.
2. `scanner.ts` incrementally reads local logs. `rollout.ts` pairs input, usage and tools. `runtime.ts` checks observed models. `cli.ts` and `chat.ts` establish terminal and Chat identity.
3. `chain.ts` evaluates grants and handoffs. The worker persists reservations before delivery. `desktop.ts` calls the local CLI. `mobile.ts` updates registered reports. Actions require fresh checks even when the displayed snapshot looks current.

## How matching works

The worker lists local workspaces and agents, then matches Codex threads against main rollout logs. A project-level `.codex-relay/running` marker takes precedence. A partial scan, ambiguous thread, simultaneous handoff or missing live binding can block actions. The worker saves a reservation before delivery and rechecks the target. Clearing display history does not reset those reservations.

**CLI.** A unique host thread ID is preferred. A workspace and timestamps can provide an estimate. Delivery also needs verified identity, such as a matching host event, launch receipt or explicit binding. For a supported unbound terminal, locate it, run `/status` there and enter the full Session UUID within two minutes. The ticket is single-use. Binding at a threshold may immediately send a stop request. Tool output, titles and short ID suffixes cannot bind a terminal.

**Native Chat.** On Windows the worker reads identity metadata from Orca's local session index in read-only mode and checks the current workspace, run and turn via the local CLI. It does not read the index's message tables. The provider thread and Orca Chat address are different identifiers. A stop steers an open turn. An explicitly authorized new submission needs a verified settled turn. A successful Chat relay requires matching completion evidence. SQLite, schema or identity failures prevent guessing another target.

**Launch receipts.** A single local launch uses separate arguments without a shell. Both direct and wrapped launch responses are supported. Conflicting layers remain unconfirmed. Chat needs a structured address and journaled first message. A terminal launch requires delivery evidence and one unique new terminal. Guard never launches a second window to compensate for a missing receipt. A confirmed address with incomplete delivery evidence can be reconciled against the local thread later. This updates history only. Check the workspace before resubmitting.

## Parsing and estimates

The worker reads local `CODEX_HOME/sessions/YYYY/MM/DD/rollout-*.jsonl` files, defaulting to the user's Codex home. It reuses unchanged files and reads complete new lines across UTF-8 boundaries. Replacement, truncation or an inconsistent sample causes a rescan. Incomplete tails wait for more data. Critical delivery checks reread the target. Schema 9 rebuilds older historical summaries. Active scans use the configured cadence and idle scans back off to 60 seconds. Workspace and agent events wake the monitor.

- Response counts prefer valid usage snapshots and skip repeated cumulative usage. A fallback groups messages and parallel calls by response boundaries. Peak context uses the largest last-response total, with pending usage considered at the guard boundary.
- Submissions merge adjacent task, input and user events. User-role evidence is separate and may include one recognized project instruction. Automatic stops are identified separately. Function and custom tool results match by type and call ID, including out-of-order returns.
- Cache hit rate weights cached input by total input. Output rate uses eligible non-reasoning tokens divided by measured time. Matching live data takes priority, with separate fallback pools of up to 50 historical sessions. Waiting between tasks does not count toward elapsed task time.

## Permissions and development

See [the eight host capabilities and local data policy](../../SECURITY.md). Follow [development and packaging](../../CONTRIBUTING.md) for type generation, strict checks, manifest validation, mock-host tests, native replays and verification of a clean archive. A simulated receipt cannot confirm support for a model on your account.

---

[Phone reports](MOBILE.md) ← [Contents](README.md) → [Quick start](QUICKSTART.md)
