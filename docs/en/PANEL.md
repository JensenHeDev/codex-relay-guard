# Sidebar and settings

[Manual](README.md) · [简体中文](../zh-CN/PANEL.md) · [Home](../../README.en.md) · v0.14.0

Open the sidebar from **Codex** in the status bar or the command palette. Palette commands can also refresh the monitor or toggle protection.

## Settings

**New installs start in monitoring mode.** Auto guard and Automatic relay are both off by default. Review active windows, then enable Auto guard in Settings for stop prompts. Also enable Automatic relay to allow verified successors. Upgrades of the same copy preserve explicitly saved choices. Unset switches default to off.

The first setting in Orca is **界面与指令语言 / Language**. These are the twelve host settings.

| Key | Default | Behavior |
| --- | --- | --- |
| `language` | `zh-CN` | Simplified Chinese or `en` for English |
| `enabled` | off | Enables automatic stop requests and relays |
| `autoRelay` | off | Allows verified successor launches |
| `warningRounds` | 75 | Response threshold, 10–95 |
| `warningTokensK` | 180 | Peak context threshold, 40–240 thousand tokens |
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

**Guard settings** starts closed. Use **Language / 语言** to switch languages. Each switch shows its state in text. If you turn off automatic protection while automatic relay is on, the relay switch reads **Paused**. The section also contains native Chat and mobile report preferences, rules and paths. The panel remembers this layout locally. Pause, invalid model and report errors remain visible when closed. Select the metrics row for sample counts, uncertain cases, the observation start and the strict comparison. Output is measured in tokens per second.

**Submitted** excludes recognized Guard stops. **User records** shows whether the local minimum of two is met and flags an included project instruction. Local results cannot guarantee platform acceptance. Tools and the coding tools included in that total share one row. See [counting rules](MODELS.md).

**One task · Continue in a new window** applies only to verified successors after a Guard stop. **Fill from template** uses this card’s project name and leaves existing text intact. Edit either field as needed. The grant takes effect when you select **Authorize successors only**.

If the name looks like a path, enter both fields manually. The form explains invalid entries and keeps the grant button disabled until you correct them. A delayed refresh cannot overwrite a newer draft. Canceling the form or losing the task binding clears it.

Confirming **Stage plan · Start here** sends the plan to the original native Chat immediately. If **Review lock** appears after a pause, check the source before choosing **Confirm unlock**. This gives you ten minutes to [grant permission again](RELAY.md).

**Recent relays** previews the two latest results while cards are active. At idle, only unverified deliveries from this preview remain visible. **Show all** opens a scrollable history of up to 30 records, including handoff links, usage and relay counts. **Show less** returns to the preview. Clearing history also removes pending history reconciliation data. Delivery safeguards remain intact.

Finished cards leave the main list after three minutes plus up to one idle polling interval. Expand retained authorizations and follow-ups to use them. Pending reviews survive restarts. Mark reviewed dismisses only that event.

Smart dispatch and New task default to Run directly for new sessions. Review plan first requests a proposal before work begins. Follow-ups to an existing Chat send only the original prompt.

### Choose an existing Chat

In **Smart dispatch**, enter the development or verification task, check the workspace path and branch, then select **Send to → Choose an existing Chat**. Guard looks up candidates only on request. Both automatic switches can stay off.

- **Eligible Chats** lists the 30 most recently completed eligible windows. **Chat ID or threadId** accepts a full UUID, including Orca’s `orca_session_id:` prefix for Chat IDs. It searches all candidates from this check. Titles, partial IDs and ambiguous matches cannot select a target. There is no default selection.
- Check the title, time, both ID suffixes, model, rounds and context, then select **Confirm follow-up**. The Chat can be absent from Follow up. The same thread keeps its context, usage, strict model and `xhigh` effort. Guard sends the prompt once without granting relay permission.
- Only successfully completed native Codex Chats with full logs on Windows qualify. **Closed tab** entries show the completion time and thread suffix. You can submit directly without reopening the tab, which may stay closed. Guard must verify the unique original thread, the previous process exit and the last successful turn. Cleared or replaced threads, CLI logs alone and pending input are ineligible.
- Work in progress, pending input or approval in the same directory, or a conflicting relay blocks submission. Guard excludes ignored or stopped Chats, credential filtering, interruptions, errors, compaction, model or effort changes and missing tool results. It also blocks at 80% of either configured threshold (60 rounds or 144K by default), with absolute cutoffs of 75 rounds, 180K context tokens or 75 tool calls.
- Check the workspace and full ID if no match appears. Guard checks again before sending. A failed check never launches a replacement. For an uncertain receipt, inspect the original Chat. Never send repeated messages to increase round counts.

### Window cards

The compact list puts higher risks first. Check the project, status and short Chat or CLI identifier. **Rounds** and **Context** show current usage against that window’s thresholds. **Pending** means context usage has yet to sync.

- Use the locate icon to find a window. Where available, **Stop** sends that window a request to wrap up. Hover or focus to check the target. **Stop chain** to the right of relay progress stops future relays. Check the project and identifier before choosing either action.
- Expand a row for authorization, binding, handoff, stop and ignore controls. With one to four windows, **Full cards** shows all cards and the review list. **Compact** returns to the list. The panel remembers the layout.
- Open **Details** below the controls for the full branch, observed model and effort, launch requirements, elapsed time, cache, submission and tool counts, local minimums, thread verification and the active grant’s expiry in local time. Cards expand independently. Refreshing or switching languages preserves the selection for the same task. A new task in the same window starts with details closed.
- Early progress toward the local minimum stays in **Details**. Hard limits, strict rule alerts, missing tool results, relay issues and requests for manual intervention remain visible on the card.

At five or more windows, choose **Filter** to reveal separate full-width fields. Search by project, branch, identifier, model or effort. Hiding the fields keeps the query, matching totals, hidden high-risk count and **Clear filters** available. Each page holds up to 40 rows. Dropping below five resets filters and pagination. Live refreshes keep the same task expanded and discard the selection when its identity changes.

At 80% of either threshold the panel warns you. At 100% it requests a stop if eligible. Percentages round down, bars saturate at 100%, and decisions use raw values. With a 180K threshold, 179,999 tokens is still below the line. Incomplete, unmatched or previous logs cannot establish current usage.

- **Locate Chat** verifies the workspace and session, then opens only the workspace. Orca 1.4.329 has no Host API to select a specific Chat tab. Another tab may still be active. Select the tab yourself and check the identifier and last task before pasting. **Locate terminal** requests focus for a verified terminal. Neither action sends input. Results show the action, time, project and short identifier on the originating row. Dismiss them manually or wait five seconds for a focused terminal and ten for other outcomes.
- **Ignore** suspends automatic handling for the selected window. **Dismiss** removes a specific finished notice or follow-up. Neither closes a terminal. A fresh event or resumed task can change the card again.

## Read relay progress

In **Details**, **First window** marks a verified starting point. A count of 3/24 means three successors have opened and 21 remain. The initial window is excluded. **Stage 3/8** is a position in the plan. **Direct continuation** lets a successor work within the approved scope of one task. **Automatic relay** appears when a native Chat takes a [new request after a natural finish](RELAY.md). The original deadline and relay budget still apply. Permission to execute the previous task has ended. A warning appears at 80% or with one relay left. Reaching or exceeding the limit prevents another relay. Pausing leaves in-flight work alone.

A pending review means the link is uncertain. Check the original before opening anything. Ended and detached cards show the last count. History retains the budget recorded then. Normal closing shows the outstanding event while actual risks stay visible.

---

[Install, update and roll back](INSTALL.md) ← [Contents](README.md) → [Choose a relay mode](RELAY.md)
