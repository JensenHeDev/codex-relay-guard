# Using Codex Relay Guard

[Home](../../README.md) · [中文指南](../zh-CN/README.md) · [Security](../../SECURITY.md) · [Build and verify](../../CONTRIBUTING.md)

## Installation and upgrades

Follow the [ZIP installation steps](../../README.md#install-from-a-release). Use an empty directory for each version. A local folder install uses publisher `local`. A Git install uses the repository owner and can create a different plugin identity. Avoid running two copies against the same windows.

```powershell
orca plugin list --json
orca plugin open local.codex-relay-guard --panel codex-relay-guard --json
```

Check for version 0.10.0, a running worker and no development override. To pause all worker activity, use `orca plugin disable local.codex-relay-guard --json`. Re-enable through Settings or `orca plugin enable local.codex-relay-guard --json` after checking any approval request. Uninstalling can delete the plugin's private data. Retain the earlier [0.9.0 release](https://github.com/JensenHeDev/codex-relay-guard/releases/tag/v0.9.0) for rollback. Check open windows and stop active stage plans before changing versions.

The manifest targets Orca 1.4.300 and newer. This guide describes Windows desktop 1.4.329. Native Chat verification needs the local Windows index and a runtime with built-in SQLite. Keep the application and CLI on the same host. A local folder or worktree and readable Codex session logs are required. The plugin does not control WSL or remote workspaces.

## Settings

The first setting in Orca is **界面与指令语言 / Language**. These are the twelve host settings.

| Key | Default | Behavior |
| --- | --- | --- |
| `language` | `zh-CN` | Simplified Chinese or `en` for English |
| `enabled` | on | Enables automatic stop requests and relays |
| `autoRelay` | on | Allows verified successor launches |
| `warningRounds` | 75 | Response threshold, 10–95 |
| `warningTokensK` | 150 | Peak context threshold, 40–240 thousand tokens |
| `stallMinutes` | 5 | Flag no progress after 2–60 minutes |
| `maxRelaysPerChain` | 24 | 1–48 successor launches, excluding the initial window |
| `pollIntervalSec` | 5 | Active scan cadence, 3–60 seconds |
| `notifyOnEvents` | on | Desktop notifications for key events |
| `strictModelAliases` | empty | Additional exact model IDs, up to 512 characters in total |
| `defaultModel` | `gpt-6.3-astra` | Model for new tasks, up to 64 characters |
| `defaultEffort` | `auto` | Model default for general models. Strict models use `xhigh` |

Two sidebar preferences live in private storage. `launchSurface` defaults to `chat` and can be changed to `terminal`. `mobileReport` defaults to enabled and requires a registered folder. Clearing history leaves these preferences and delivery safeguards intact.

Switching languages preserves workspace selection, drafts and authorization. Newly generated instructions, summaries and notifications use the selected language. Historical events retain their original text. Project names, user input and external errors are not translated. Static manifest commands use bilingual labels.

## Read the panel

**Active** counts all displayed windows whose host state is working, waiting or blocked. This includes stalled windows and ignored windows. Ignored is a subset of active and is excluded from the highest guarded usage and automatic interventions. **Finished** counts every displayed card whose host state is `done`, including pending verification, interruptions awaiting dismissal and follow-ups. Their sum is the full list size before filters. Healthy completions may leave the desktop list. The status bar tooltip uses the same counts. The review strip counts only its own subset. Historical samples have a separate denominator.

With fewer than five cards, the review strip initially shows up to three entries. At five or more, use the stacked filter and search fields. Search project, branch, identifier, model or effort. The compact list shows up to 40 rows per page. Page size, match count and hidden high-risk warnings remain separate from the totals. Matching cards stay expanded across refreshes only while the same task is present.

Each compact row shows separate meters for assistant responses and context. A typical new task keeps initial target shortfalls inside the details. At 80% of either threshold the panel warns you. At 100% it requests a stop if eligible. Percentages round down, bars saturate at 100%, and decisions use raw values. With a 150K threshold, 149,999 tokens is still below the line. Incomplete, unmatched or previous logs cannot establish current usage.

- **Locate** checks the workspace, agent and available identity evidence before opening the original location. It sends no input. For Chat the worker may use Orca's local accessibility interface without a screenshot on that click only. Ambiguous or inaccessible tabs may leave only the workspace open.
- **Ignore** suspends automatic handling for the selected window. **Dismiss** removes a specific finished notice or follow-up. Neither closes a terminal. A fresh event or resumed task can change the card again.
- Recent review records normally last five minutes. Ended interruptions without a follow-up remain for ten minutes after the last event. Identified shortfalls can persist after a tab closes or a worker restarts. Resume only for genuine work. Hard-limit sessions are excluded from follow-up.
- A possible stall requires a uniquely matched, complete, open task in the working state. Input, actual response or reasoning events, tool activity and new usage advance the progress clock. Connection retries, generic warnings, metadata and duplicate cumulative snapshots do not. A verified unanswered input can already be stale at first scan. A task marker alone gets a full observation interval. Missing or ambiguous logs cannot establish a stall.
- Waiting, blocking, ending, disappearance, rebinding or a new run resets the observation interval. One notice is issued per stall. A silent long-running tool can also cause this warning. Inspect the original window and connection before acting. This warning does not send input, restart the task or terminate a process.

## New tasks and protection

Select a local workspace and choose a handoff, feature, read-only audit or final review preset. Each has its own draft. Read-only audits report in chat without creating a handoff or opening a successor. This is a prompt convention. Worker permissions remain unchanged.

Strict models include the GPT-6.3 family and exact, case-insensitive aliases separated by commas or whitespace. Strict launches lock effort to `xhigh`. A regular strict first turn proposes a plan and awaits confirmation. Ordinary general models may proceed directly and accept `auto`, `low`, `medium`, `high`, `xhigh` or `max` when supported. With `auto`, the worker omits an explicit effort. Relays prefer a verified model and its associated effort. A launch request is separate from observed runtime evidence.

| Condition | Action |
| --- | --- |
| Normal threshold | Request a handoff on either configured threshold. If delivery is unsafe, show a manual review warning. |
| Strict or protected session | Require completed tool evidence and at least 16 confirmed responses with two user-role records for strict continuation. A model switch, mismatch or effort violation can prevent relay even after switching back. |
| New input after a verified stop | A separate final warning can fire once at 85 responses or 225K context after a new non-Guard input and a distinct task ID. It requires evidence the earlier stop completed. It never opens another window. At an estimated 99 responses it only warns. |
| Hard boundary | At 100 responses for protected sessions or 250K context for any model, withhold further stop prompts. A pending usage record can already block delivery. Other clients can still send messages. |
| General model | Keep normal stop, stall and completion checks. No strict response minimum, 100-response ceiling or final 85/225K stop applies. |

An explicitly identified Pirten provider adds strict response and tool safeguards without forcing a different model's effort. Unknown models get conservative limits. A single large response or polling delay may cross a boundary. Guard never switches a running model, rewrites the Codex configuration or compresses a conversation.

Some CLI features can issue auxiliary requests to other models. A provider may route unsupported models differently. Review provider rules and `codex features list` locally. Requests with no local log are invisible to Guard. No local metric establishes account eligibility or online acceptance.

## Authorized stages

Enable automatic protection and relay. On an eligible native Chat, verify the workspace, branch, model and effort, then choose the authorization action. Submit one approved stage per line, up to 2,000 characters, with distinct outcomes. An active turn receives steering. A verified settled Chat may receive a new submission while still listed, for up to one hour. Alternatively, select the one-time continuous execution option in the new task form. Read-only audits cannot start a chain.

```text
Implement the configuration parser and run valid and invalid input tests.
Connect the parser to the command line and verify exit codes with integration tests.
```

The first window takes the first stage. The stop threshold is the lower of the configured limits and 65 responses or 150K tokens, applied independently. The chain lasts up to 12 hours, with at most five windows per stage. The initial window is free of the relay count. The default is 24 relays and the maximum is 48. Keep the desktop awake and the workspace available for overnight work.

A stage may finish naturally or after a stop request. The worker checks the local task, source file, authorization, model, work evidence and current workspace. It rejects duplicate stages, conflicting work, unexpected input, ambiguous delivery and stale handoffs. Stopping the chain, ignoring the window or disabling protection or relay ends the authorization. In-flight tools may finish normally. Re-enabling a switch does not revive the old plan.

- **DONE** requires paired coding work after authorization, a recognized successful check after the last recognized edit, all four handoff sections and the exact standalone line `<!-- guard-check: passed -->`. This advances to the next approved stage or ends the chain.
- **CONTINUE** keeps the same stage and needs an actionable next step. Two consecutive windows without verifiable progress pause the chain.
- **BLOCKED** pauses for review. The plugin cannot resolve approvals or widen the plan. It does not run your acceptance tests itself. Unknown wrappers and missing exits require manual verification.

## Stop requests and handoffs

A regular stop asks the agent to finish existing tool calls and write a fresh root `HANDOFF.md`. Read-only work reports in chat. Use the exact project and stage supplied by Guard. Preserve the supplied unique marker line immediately below the first line. The illustration uses a placeholder that does not pass verification.

```markdown
# demo-app 1/1 CONTINUE
[unique line supplied by the current request]

## Current Progress
Parser implemented. Command-line integration remains.

## Changed Files
- src/parser.ts

## Validation Results
Parser tests passed.

## Next Steps
Connect the parser to the CLI and run exit-code tests.
```

Use exactly four nonempty level-two sections in one language, in order. The compatible Chinese set is 当前进度, 已改文件, 验证结果, 下一步清单. Mixed, reordered, duplicated or extra level-two headings cannot authorize continuation. Valid regular DONE or BLOCKED results end the relay. A marker alone cannot authorize a launch. Staged handoffs additionally check the approved stage and file digest. Symlinks and handoffs over 256 KiB are rejected.

During closing, the panel distinguishes the model finishing, tool returns, a new handoff, reply completion, host confirmation, an unverified background exit and final verification. The timer follows the current phase. A qualifying host wait produces one reminder after about a minute. A command session handle acknowledges a tool call but does not prove the exit code. Record unknown checks as pending. If background writes make continuation unsafe, use BLOCKED. Avoid repeated polling or rerunning an uncertain command.

After host completion, an eligible CONTINUE can wait about two minutes for late tool, usage or Chat completion evidence. The worker checks the same request again without resending it. Changes to the file digest, task, input, run, workspace or authorization can cancel continuation. A restart preserves the original deadline. A pending or ambiguous outcome is a reason to inspect the original window.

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
- Local compliance uses up to 20 recent completed strict main sessions from a pool of up to 50. Subagents, duplicates and incomplete or active logs are excluded. Model violations, compression, missing tool returns and excess rounds take priority. Errors and interruptions can be uncertain. Missing tools, insufficient responses, ambiguous tool evidence, a 15-response boundary and insufficient user roles are classified separately. Uncertain entries are excluded from the ordinary denominator. With 13 passing, four failing and three uncertain sessions, the result is 13/17. The strict comparison counts uncertain entries against the total. Resetting the observation start filters the display without deleting logs.

## Phone reports

Pair the phone with the same desktop. Register an empty local folder once, then open **Codex Relay Guard → Files** on the phone.

```powershell
$folder = Join-Path $HOME 'Codex Relay Guard'
if (!(Test-Path -LiteralPath $folder)) { New-Item -ItemType Directory -Path $folder | Out-Null }
orca repo add --path $folder --kind folder --environment local --json
```

- `Status.md` shows current activity, a six-item glance for larger lists, details and recent completions.
- `Alerts.md` prioritizes boundary, delivery, stall, interruption and handoff issues.
- `Relays.md` covers up to 30 records from the past ten minutes. Delivered means the task reached the surface. It says nothing about task completion.

Changes normally coalesce over ten seconds. Unchanged pages refresh about once a minute. Completed windows can remain for five minutes, interruptions for ten. File ownership checks reject unrelated files, symlinks and oversized files. Turning reports off attempts to replace owned pages with a disabled notice on the next normal scan. Do this before removing the folder or disabling the plugin. The pages contain short project and branch names. Keep access private. Continue conversations in the original Orca thread or terminal.

## Troubleshooting

| Symptom | Check |
| --- | --- |
| No cards or stale readings | Verify the local workspace, active Codex thread, log directory, permissions and complete trailing record. Refresh once. |
| A list appears short | Clear search and filters. Check pagination, hidden warnings and the separate finished count. |
| An unchanged round remains visible | Check the progress timer and original connection. A working host state alone cannot prove a stall. A long silent tool may still be working. |
| No successor | Check host completion, the handoff version, all tool returns, Chat receipt, limits and conflicting work in the same directory. Wait for pending verification. |
| Wrong language in old entries | Check the event date. Historical messages, external text and drafts are preserved. |
| Phone data older than two minutes | Reopen the file. Check desktop availability, registration, ownership and access. |
| Unconfirmed delivery | Locate the existing window first. Do not resend or launch again on an uncertain receipt. |

[Permissions and data](../../SECURITY.md) · [Tests and packaging](../../CONTRIBUTING.md) · [Changes](../../CHANGELOG.md) · [MIT license](../../LICENSE)
