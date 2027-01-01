# How it works and permissions

[Manual](README.md) · [简体中文](../zh-CN/INTERNALS.md) · [Home](../../README.en.md) · v0.14.0

## From logs to actions

1. `worker.ts` handles events and panel requests. `polling.ts` schedules scans. `monitor.ts` reconciles host windows, saves private state and publishes snapshots.
2. `scanner.ts` incrementally reads local logs. `rollout.ts` pairs input, usage and tools. `runtime.ts` checks observed models. `cli.ts` and `chat.ts` establish terminal and Chat identity.
3. `chain.ts` evaluates grants and handoffs. The worker persists reservations before delivery. `desktop.ts` calls the local CLI. `mobile.ts` updates registered reports. Actions require fresh checks even when the displayed snapshot looks current.

## How Guard verifies a stage

1. **Scope.** `rollout.ts` starts a fresh work record on launch or a new grant. Function and custom calls pair by type and nonempty `call_id`. Pre-grant calls, mismatched types, duplicate receipts and anonymous records cannot establish success. Repeated in-flight IDs make attribution ambiguous. Legacy anonymous pairing only tracks missing returns.
2. **Entry point.** `check-literal.ts` and `check-invocation.ts` parse bounded JSON or a literal subset of a single tool call. Duplicate keys, computed arguments and incomplete inputs cannot establish success. `check-command.ts` examines the actual entry point, arguments and limited two-step build chains. It distinguishes known checks, standalone tests, compilation, reads and rejected attempts without executing logs, looking up environment values or probing project manifests.
3. **Result.** `check-result.ts` checks tool status, terminal exit and output streams before crediting pass lines or positive counts. Running, failed, truncated or empty runs take priority. Batch requests must match the summary and any details. Evidence cannot transfer between items. An exit printed in the body or a self-reported pass cannot establish success.
4. **Ordering.** `check-work.ts` groups overlapping checks into one round. A late success cannot override a failure or uncertain result in that round. Starting an edit invalidates previous success and checks started during the edit. Only edits confined to the root handoff with no attached command are exempt. Failed compiles remain pending until rebuilt. Reads cannot establish success.
5. **Completion.** A background handle pairs the tool call while the check stays active. Only an empty-input `write_stdin` on the original handle in the same grant and task can continue it. Guard retains the strength of passing evidence and failures across chunks. A missing exit, uncertain chunk boundary or mismatched or conflicting handle prevents success. Panel hints in `background.ts` are independent.
6. **Decision.** For staged `DONE`, `chain.ts` checks paired work, a passing round, no pending checks or edits, the handoff version, four sections and a unique pass marker. Guard rereads the original log and compares work evidence before acting. See [relay conditions](RELAY.md) for regular and single-task continuation and [Stage verification](CHECKS.md) for examples.

## How matching works

The worker lists local workspaces and agents, then matches Codex threads against main rollout logs. A project-level `.codex-relay/running` marker takes precedence. A partial scan, ambiguous thread, simultaneous handoff or missing live binding can block actions. The worker saves a reservation before delivery and rechecks the target. Clearing display history does not reset those reservations.

**CLI.** A unique host thread ID is preferred. A workspace and timestamps can provide an estimate. Delivery also needs verified identity, such as a matching host event, launch receipt or explicit binding. For a supported unbound terminal, locate it, run `/status` there and enter the full Session UUID within two minutes. The ticket is single-use. Binding at a threshold may immediately send a stop request. Tool output, titles and short ID suffixes cannot bind a terminal.

**Native Chat.** On Windows the worker reads identity metadata from Orca's local session index in read-only mode and checks the current workspace, run and turn via the local CLI. It never selects message bodies or tool output from that index. The provider thread and Orca Chat address are different identifiers. A stop steers an open turn. An explicitly authorized new submission needs a verified settled turn. A successful Chat relay requires matching completion evidence. SQLite, schema or identity failures prevent guessing another target.

**Smart dispatch.** A history lookup sends only the workspace ID and state stamp to the worker. Candidates include visible native Chats and verified closed tabs with complete logs, independently of card expiry. The temporary ticket binds the workspace state, Chat, provider thread, runtime fence, turn and log version. Restarting the worker invalidates it. After confirmation the worker rechecks the pane, idle workspace and full log. It saves a digest of the thread and task IDs before submission to prevent duplicates across pane closure, clearing displayed history and restarts. Only a matching `admitted_submitted` receipt confirms submission. An uncertain submission is never retried automatically. Orca cannot make the last check and send atomic. Avoid resetting a Chat during submission.

**Closed tabs.** On Orca 1.4.329, `agent.listSessions` returns a limited set of summaries and `agent.resume` opens a terminal. Guard uses the local read-only index and official CLI instead. It checks the local path with `worktree show`. The v2 record must have no tab, a confirmed process exit and a released lease. The current handle, account directory, model and effort must agree. Only identifiers and state are checked in the queue, turn and submission records. A fresh scan must match the native log’s file identity, content digest, thread and last task. Before submission `agent show` must return the same Chat ID with zero places. Guard calls `agent send` once and checks the actual session, epoch and runtime fence in the receipt. If the tab reopens, check again. Submission may leave the tab closed. Guard never starts a substitute or treats a closed tab as a live target for automatic stops.

**Launch receipts.** A single local launch uses separate arguments without a shell. Both direct and wrapped launch responses are supported. Conflicting layers remain unconfirmed. Chat needs a structured address and journaled first message. A terminal launch requires delivery evidence and one unique new terminal. Guard never launches a second window to compensate for a missing receipt. A confirmed address with incomplete delivery evidence can be reconciled against the local thread later. This updates history only. Check the workspace before resubmitting.

## Parsing and estimates

The worker reads local `CODEX_HOME/sessions/YYYY/MM/DD/rollout-*.jsonl` files, defaulting to the user's Codex home. It reuses unchanged files and reads complete new lines across UTF-8 boundaries. Replacement, truncation or an inconsistent sample causes a rescan. Incomplete tails wait for more data. Critical delivery checks reread the target. Schema 10 rebuilds older historical summaries on first read. Incremental scans copy nested state before changing it. The verification cache keeps pairing data, counters, status and digests of commands or handles. Raw commands, environment values, output and background handles stay out of this cache. Active scans use the configured cadence and idle scans back off to 60 seconds. Workspace and agent events wake the monitor.

- Response counts prefer valid usage snapshots and skip repeated cumulative usage. A fallback groups messages and parallel calls by response boundaries. Peak context uses the largest last-response total, with pending usage considered at the guard boundary.
- Submissions merge adjacent task, input and user events. User-role evidence is separate and may include one recognized project instruction. Automatic stops are identified separately. Function and custom tool results match by type and call ID, including out-of-order returns.
- Cache hit rate weights cached input by total input. Output rate uses eligible non-reasoning tokens divided by measured time. Matching live data takes priority, with separate fallback pools of up to 50 historical sessions. Waiting between tasks does not count toward elapsed task time.

## Permissions and development

See [the eight host capabilities and local data policy](../../SECURITY.md). Follow [development and packaging](../../CONTRIBUTING.md) for type generation, strict checks, manifest validation, mock-host tests, native replays and verification of a clean archive. A simulated receipt cannot confirm support for a model on your account.

---

[Phone reports](MOBILE.md) ← [Contents](README.md) → [Quick start](QUICKSTART.md)
