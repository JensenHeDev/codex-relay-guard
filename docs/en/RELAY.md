# Choose a relay mode

[Manual](README.md) · [简体中文](../zh-CN/RELAY.md) · [Home](../../README.en.md) · v0.14.0

## When a stop request fires

With the defaults, 33 responses and 152K context put the context meter at 84%. Guard shows a warning. At **75 responses or 180K**, Auto guard asks an eligible window to finish. Upgrades preserve lower thresholds you explicitly saved.

A protected window that accepts new work after a verified stop can receive one final reminder at **85 responses or 225K**. Guard withholds further stop prompts at 100 responses for protected windows or 250K for any model. [See protection rules](MODELS.md)

## Three relay modes

**Regular automatic relay** opens a successor only after a verified stop and handoff. A verified continuation of the same Run directly task keeps that preference. Other regular strict successors review the plan first.

**One task · Continue in a new window** is for one agreed task that may span windows. Enable both switches. On a verified, active Chat or CLI card, check the workspace and open **Details** to confirm the branch, model and effort before opening the authorization form. Enter the scope and acceptance criteria yourself or choose **Fill from template**. It uses the card’s project name and fills only blank fields. Review both fields, edit as needed and select **Authorize successors only**. This sends no input to the source. Only a verified `CONTINUE` after a Guard stop starts a successor that checks the workspace and proceeds directly. New sessions from Smart dispatch and New task default to Run directly. Choose Review plan first to pause for approval. Neither option grants stage authorization.

**Stage plan · Start here** sends a stage plan to a native Chat. Stages can advance on verified natural completion or continue after a stop.

## A grant for one task

**Fill from template** names the project in both fields. The scope limits work to the current agreed task and asks for clarification if needed. The acceptance criteria call for relevant checks, results and any gaps. Add specific requirements before granting permission. The template uses the card’s project name without reading conversation text. If the name is missing or unsuitable, fill in the fields manually.

To restore a single field, clear it and select **Fill from template** again. The button is disabled while both fields contain text. Canceling or losing the task binding discards the draft.

For example, enter “Fix truncated Unicode export filenames and preserve the API” and “Add a regression case, run export tests and compare the legacy format”. Use one line per field, up to 900 characters each. Describe the work in one field and how to verify it in the other. The fields must differ after trimming. Remove preset instructions, control characters, HTML comments and Guard markers. Omit sensitive information. Only the explicit panel action grants permission. Log text, a window number or a writable handoff cannot grant it.

- **Availability** requires a unique deliverable working task, verified model and effort, no competing work or grant for that directory, and headroom under the warning and hard limits. Read-only audits and settled or uncertain windows are excluded. Recheck the task if the form closes.
- **Scope** stays on the same workspace, directory, branch, model and effort. The source is bound to its thread, log identity, task, input counts and Chat or terminal instance. Each child needs the local launch receipt, first input marker, thread and file. Its prompt requires a review of the handoff, local changes and background results, and a pause for new risks, destructive actions or approvals. Guard cannot assess the risk of every command.
- **Continuation** requires a manual or automatic Guard stop, host completion, matching task completion, paired tools and a fresh handoff. Use `# project-name 1/1 CONTINUE`, the unique marker, all four sections and an actionable next step. Repeated progress and next steps, extra input, conflicting evidence or exhausted limits halt the chain. A natural finish, `DONE` or `BLOCKED` opens no window. This mode has no stages. A reported `DONE` is a statement from the source.
- **Lifetime** is at most 12 hours. Existing relays count against the lower of the original and current limits. Each stop threshold is capped independently at 75 responses and 180K. Select **Stop chain**, ignore the window or disable either switch. In-flight tools and submitted requests may finish. Only a verified grant can resume after a restart. Uncertain deliveries pause without retry.

**Sending a new request in the same native Chat.** When a task finishes normally before a stop, Guard records completion and clears the original scope. For the next request it verifies the prior completion, new task ID, user input and unique Chat, thread and log binding. The card then shows **Automatic relay**. Even past the manual unlock cutoff, Guard uses the lower of each configured threshold and its cap of 75 responses or 180K. The original time limit and relay budget still apply. The last window still receives a stop. Once the budget is exhausted, even a valid `CONTINUE` opens no successor. Strict models ask for plan confirmation in the successor. This path excludes mid-task edits, interruptions, older locked records and input after a stop.

## Grant permission again after a pause

New input or a request for human intervention can pause a grant. Resolve outstanding decisions in the original window and check the latest input. **Review lock** appears only for a running task with a unique, verifiable binding that passes the safety checks.

1. Select **Review lock**. Guard checks the workspace, branch, session, task, log and Chat or terminal instance. The model must be unchanged and effort must remain `xhigh`. The check applies only to this window and expires in two minutes. You can cancel.
2. If the scope is clear, select **Confirm unlock**. Guard checks again and consumes the confirmation. This sends no input, opens no window and leaves the previous plan paused.
3. Within ten minutes, enter and confirm a new scope under **One task · Continue in a new window** or choose **Stage plan · Start here** on an eligible native Chat. Guard checks again before granting permission. A successful grant replaces the old binding and carries over the relay count. The paused record retains no plan text.

Review and unlock state live only in worker memory. New input, identity changes, expiry or a worker restart invalidate them. An explicit stop, a Guard brake, a read-only audit, a finished task, an invalid log, uncertain delivery, other active work in the directory or an exhausted budget prevents unlocking. **Mark reviewed** only dismisses a notice.

**Unlock limits** are 80% of each stage warning threshold. Guard caps the configured thresholds at 75 responses and 180K context tokens before applying the percentage. By default, reaching **60 responses or 144K** blocks unlocking. Pending usage counts too. Finish the current work and check the handoff.

## Authorized stages

Enable automatic protection and relay. On an eligible native Chat, verify the workspace, branch, model and effort, then choose **Stage plan · Start here**. Submit one approved stage per line, up to 2,000 characters, with distinct outcomes. An active turn receives steering. A verified settled Chat may receive a new submission while still listed, for up to one hour. Alternatively, select the one-time continuous execution option in the new task form. Read-only audits cannot start a chain.

```text
Implement the configuration parser. Run java tests/RunjSmoke.java to check valid and malformed input.
Connect the parser to the command line, add exit-code regressions and run the full suite.
```

The first window takes the first stage. The stop threshold is the lower of the configured limits and 75 responses or 180K tokens, applied independently. The chain lasts up to 12 hours, with at most five windows per stage. The initial window is free of the relay count. The default is 24 relays and the maximum is 48. Keep the desktop awake and the workspace available for overnight work.

A stage may finish naturally or after a stop request. The worker checks the local task, source file, authorization, model, work evidence and current workspace. It rejects duplicate stages, conflicting work, unexpected input, ambiguous delivery and stale handoffs. Stopping the chain, ignoring the window or disabling protection or relay ends the authorization. In-flight tools may finish normally. Re-enabling a switch does not revive the old plan.

- **DONE** requires paired coding work after authorization, a passing round of checks started after the last recognized edit finished, all four handoff sections and exactly one standalone line `<!-- guard-check: passed -->`. This advances to the next approved stage or ends the chain.
- **CONTINUE** keeps the same stage and needs an actionable next step. Two consecutive windows without verifiable progress pause the chain.
- **BLOCKED** pauses for review. The plugin cannot resolve approvals or widen the plan. It does not run your acceptance tests itself. Unknown wrappers and missing exits require manual verification.

### Reporting the first stage

In the Java example above, finish editing code and tests, then run the agreed smoke test separately. Suppose the paired tool receipt in this window is `{"exit_code":0,"output":"RunjSmoke OK"}` and all other checks passed. Write root `HANDOFF.md` in a separate edit. Replace the placeholder on line two with the exact marker line from the current grant.

```markdown
# demo-app 1/2 DONE
[unique line supplied by the current grant]
<!-- guard-check: passed -->

## Current Progress
The parser handles valid and malformed configuration.

## Changed Files
- src/Parser.java
- tests/RunjSmoke.java

## Validation Results
- java tests/RunjSmoke.java exited with code 0 and printed RunjSmoke OK.

## Next Steps
- Connect the CLI, test exit codes and run the full suite.
```

For this standalone test, `RunjSmoke OK` alone, an exit code alone or a zero-test run cannot justify `DONE`. A late success cannot cancel a parallel failure. A batch must include the standalone test’s own full output. Keep the original receipt. A handoff cannot replace it, and Guard cannot determine coverage. See [Stage verification](CHECKS.md).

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

Place the unique handoff marker on its own line below the header. A stage verification marker also needs its own line. Avoid copying extra example markers. Include at least one line of prose in each section outside fenced code blocks and HTML comments. You can add fenced commands and output. Headings and markers inside those blocks do not count.

Use exactly four nonempty level-two sections in one language, in order. The compatible Chinese set is 当前进度, 已改文件, 验证结果, 下一步清单. Mixed, reordered, duplicated or extra level-two headings cannot authorize continuation. Valid regular DONE or BLOCKED results end the relay. A BLOCKED result or an exhausted relay budget leaves a pending review that survives clearing history. Acknowledging it or raising the limit cannot repeat delivery. A marker alone cannot authorize a launch. Staged handoffs additionally check the approved stage and file digest. Symlinks and handoffs over 256 KiB are rejected.

A regular relay requires a function or custom tool call before the stop. Protected sessions also need at least 16 responses before the stop. At verification, Guard checks for a usage snapshot, two user-role records and a recognized coding tool in protected sessions. An early manual stop uses the same checks. A short task with high context usage can receive a stop and still be ineligible for a successor.

Guard rechecks usage before opening a window. Automatic continuation stops at 100 responses for protected models, including a pending 100th response, or at 250K for any model. A logged interruption or error, or a strict model alert, also prevents a successor.

Guard checks the workspace branch before sending a stop and before launching a successor. A branch change detected after a regular stop cancels that continuation. Switching back does not replay it. Check the branch, local changes and handoff in the original window.

If the host reports failure for this task during or after delivery of the stop request, Guard halts this relay even if the window immediately shows “Working” again. Check the original window for the cause and the tool receipts. Failures from an earlier task, a different session, workspace or terminal do not cancel this relay.

During closing, the panel distinguishes the model finishing, tool returns, a new handoff, reply completion, host confirmation, an unverified background exit and final verification. The timer follows the current phase. A qualifying host wait produces one reminder after about a minute. A session handle acknowledges the call. When closing, allow at most one brief empty-input `write_stdin` on the original handle for a short command. Stage verification can use the final receipt from the same grant and task. A cleared panel hint alone cannot establish success. Record unknown checks as pending. If background writes make continuation unsafe, use BLOCKED. Avoid repeated polling or rerunning an uncertain command.

After host completion, an eligible CONTINUE can wait about two minutes for late tool, usage or Chat completion evidence. The worker checks the same request again without resending it. Changes to the file digest, task, input, run, workspace or authorization can cancel continuation. A restart preserves the original deadline. For single-task and staged relays, reserving a successor keeps the source failure checks and any running verification timer active. A matching failure or reaching the two-minute deadline before dispatch stops the launch. A pending or ambiguous outcome is a reason to inspect the original window.

---

[Sidebar and settings](PANEL.md) ← [Contents](README.md) → [Stage verification](CHECKS.md)
