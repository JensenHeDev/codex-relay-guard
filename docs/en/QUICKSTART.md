# Quick start

[Manual](README.md) · [简体中文](../zh-CN/QUICKSTART.md) · [Home](../../README.en.md) · v0.14.0

Codex Relay Guard monitors local Codex Chat and CLI sessions in Orca on Windows. As a task approaches a limit, Guard can ask it to wrap up and open a successor after verifying the handoff.

## First run

1. **New installs monitor only.** Both switches are off by default. Upgrades retain explicit settings. Check running windows before opting in. Pick one [installation method](../../README.en.md). If you use a local copy, install the new ZIP over it. Keep only one copy running and let relays finish before upgrading.
2. Select **Codex** in Orca’s status bar. Open **守护设置**, choose **English** under **语言 / Language** and select a mode below.
3. Expand the window and check its project, branch and session identifier. The two bars track assistant responses and peak context. A warning appears when either reaches 80% of its threshold.

| Goal | Auto guard | Automatic relay |
| --- | --- | --- |
| Monitor only | Off | Inactive while guard is off |
| Request a handoff and let me resume manually | On | Off |
| Continue automatically after verification | On | On |

## Send a task to the right workspace

Choose **Smart dispatch**. Paste up to 2,000 characters and check the matched path and branch. If no workspace matches or several match, choose one manually. Choose a new session or a verified short Chat.

To resume development or verification, choose **Send to → Choose an existing Chat**. Select the Chat or paste its full Orca Chat ID (with or without `orca_session_id:`) or Codex `threadId`. Check the title, both ID suffixes, model and usage, then choose **Confirm follow-up**. Guard sends the prompt once to that Chat. Eligible closed tabs appear by completion time. You can send without reopening the tab, which may stay closed. If delivery is uncertain, check Orca history and avoid resending. [See eligibility rules](PANEL.md#choose-an-existing-chat).

## Choose a relay mode

**One task · Continue in a new window** is for one agreed task that may span windows. Enable both switches and open the form on a verified, active Chat or CLI card. Enter the scope and acceptance criteria yourself or choose **Fill from template**. It uses the card’s project name and fills only blank fields. Review both fields, edit as needed and select **Authorize successors only**. This sends no input to the source. Only a verified `CONTINUE` after a Guard stop starts a successor that checks the workspace and proceeds directly. New sessions from Smart dispatch and New task default to Run directly. Choose Review plan first to pause for approval. Neither option grants stage authorization.

[Choose a relay mode](RELAY.md) · [Stage verification](CHECKS.md)

**Regular automatic relay** does not pre-approve a stage list. After the current window receives a stop request, Guard opens one successor only when it can verify the handoff, completion state, tool receipts, workspace and delivery evidence. `DONE`, `BLOCKED` or incomplete evidence leaves the task for your review.

**Stage plan · Start here** is for a sequence with an agreed scope and acceptance checks. On the native Chat card, authorize one stage per line and include its check. Guard binds the plan to the current workspace, branch, Chat, model and effort, then advances only that list. Each stage can use up to five windows, the plan lasts up to 12 hours and the default relay limit is 24, configurable from 1 to 48.

The best time to authorize is after discussing the plan and acceptance checks in the original Chat. Confirm both switches are on, the card's workspace, branch, session identifier, model and effort are correct, no tool call or stop warning is pending, and the window is below the continuous-task limits of **75 responses and 180K context tokens**. Do not click while approval or scope is unclear, extra input has changed the task, work is failed or blocked, the card is a read-only audit, Chat identity is ambiguous, another plan or delivery is active, or a delivery is unconfirmed. A missing action means Guard could not verify the conditions safely. Check the original window and relay history instead of copying a marker to restart.

If you see “1 submitted” and two user records, check for a project instruction. Submissions exclude Guard stops. Meeting the local minimum cannot guarantee platform acceptance.

If **Review lock** appears after a pause, check the task and any new input in the original window. Select **Confirm unlock** within two minutes. You then have ten minutes to choose a fresh grant. Unlocking sends nothing and opens no window. The previous plan stays paused. See [unlock conditions](RELAY.md).

## Start and finish a task

- **Regular work.** Use your existing window or choose **New relay task**. With Auto guard on, the default stop request comes at **75 assistant responses or 180K context tokens**, whichever comes first. Wait for tools to return, the agent to write `HANDOFF.md` at the project root and the turn to finish. Check **Show all** in recent relays. Read-only audits report in chat.
- **Approved stages.** Once the scope and acceptance criteria are clear, turn on both switches. On an eligible native Chat card, select **Stage plan · Start here**. Write one stage and its check per line, such as “Fix exported filenames and run the export tests.” Review before confirming. Stop requests come at **75 responses or 180K tokens**, or earlier if you set lower thresholds.
- **Guardrails after authorization.** Successor windows stay in the same workspace and must not switch models, compact the conversation, open their own windows, grant approval or expand the scope. Guard checks paired coding-tool activity, a marked four-section `HANDOFF.md` and matching identity, task, branch, file version and receipt. Staged `DONE` also requires a passing round of checks started separately after the final edit finishes. Keep complete receipts. Two windows without verifiable progress, five windows on one stage, the 12-hour lifetime or the relay limit pause the plan.
- **End a plan.** Choose **Stop chain** to prevent future launches. Let in-flight tools finish. Selecting **Ignore** for that window or turning off **Auto guard** or **Automatic relay** also ends its authorization. Turning the switches back on does not resume the plan. Check the original window and handoff before continuing manually.

## Before sending anything twice

| What you see | What to do |
| --- | --- |
| Several Chat titles look alike | **Locate Chat** only opens the workspace. Select the tab yourself before pasting. Check the session identifier and last task. A shortened title can match several tabs. |
| Possible stall or manual finish requested | Check the original window, connection and running tools. A long tool call may be silent. Wait for its result before wrapping up. |
| No successor or unclear delivery | Check recent relays and the original window. Resume manually from the handoff only after confirming the earlier operation ended and no successor took over. |

Local log estimates cannot guarantee platform acceptance. Under strict protection, avoid switching models, compacting the conversation or padding turn counts. See the [full guide](README.md) for eligibility, limits and troubleshooting.

---

[How it works and permissions](INTERNALS.md) ← [Contents](README.md) → [Install, update and roll back](INSTALL.md)
