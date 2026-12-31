<p align="center">
  <a href="README.md">简体中文</a> &nbsp;|&nbsp; <strong>English</strong>
</p>

<p align="center">
  <img src="assets/github/crg-hero-banner-en.jpg" width="100%" alt="Codex Relay Guard · Local Codex session monitoring and handoffs for Orca">
</p>

<p align="center">
  <a href="https://github.com/JensenHeDev/codex-relay-guard/releases/latest"><img alt="Latest release" src="https://img.shields.io/github/v/release/JensenHeDev/codex-relay-guard?color=2463eb"></a>
  <a href="https://github.com/JensenHeDev/codex-relay-guard/releases"><img alt="Release downloads" src="https://img.shields.io/github/downloads/JensenHeDev/codex-relay-guard/total?color=07856b"></a>
  <a href="https://github.com/JensenHeDev/codex-relay-guard"><img alt="Orca for Windows" src="https://img.shields.io/badge/Orca-Windows-495abf"></a>
  <a href="https://github.com/JensenHeDev/codex-relay-guard/stargazers"><img alt="GitHub Stars" src="https://img.shields.io/github/stars/JensenHeDev/codex-relay-guard?color=b77812"></a>
  <a href="https://github.com/JensenHeDev/codex-relay-guard/blob/main/LICENSE"><img alt="MIT License" src="https://img.shields.io/badge/license-MIT-516173"></a>
</p>

<p align="center">
  <a href="docs/en/QUICKSTART.md"><strong>Quick start · Essentials</strong></a> &nbsp;·&nbsp;
  <a href="https://github.com/JensenHeDev/codex-relay-guard/releases/tag/v0.11.0"><strong>Download v0.11.0</strong></a> &nbsp;·&nbsp;
  <a href="docs/en/README.md">User guide</a> &nbsp;·&nbsp;
  <a href="CHANGELOG.md">Changelog</a> &nbsp;·&nbsp;
  <a href="SECURITY.md">Security</a> &nbsp;·&nbsp;
  <a href="LICENSE">MIT</a>
</p>

# Codex Relay Guard

**Unofficial community plugin. Not affiliated with or endorsed by OpenAI.**

Monitor local Codex Chat and CLI windows from the Orca sidebar. See which task needs attention, how many responses it has used and how close it is to the context limit. Guard can ask a verified window to finish its work and write `HANDOFF.md`. It opens a successor in the same workspace only after checking the handoff, completion and delivery evidence.

## Install and update from GitHub

Choose the GitHub route or the release ZIP below. **If you already use a local folder, install the new ZIP over that copy.** Git installs use the repository owner as publisher. Folder installs use `local.codex-relay-guard`. Running both can duplicate stop requests, relays or reports. Before changing channels, let deliveries finish and disable the old copy. Uninstalling can delete preferences, history and delivery records. Separate plugin keys do not share data automatically.

```powershell
orca plugin install https://github.com/JensenHeDev/codex-relay-guard --json
orca plugin list --json
```

Without a ref, Orca prefers the latest version tag. Verify publisher `JensenHeDev`, repository, version and [eight capabilities](SECURITY.md). For approval use the exact command in the current response. For subsequent updates, replace the placeholder with the installed `pluginKey` from the list.

```powershell
orca plugin update "<pluginKey>" --json
```

A version tag tracks newer tags. A branch follows its latest commit and a commit pin stays fixed. Verify the version and a single running worker after updating. Community listings can lag or be unavailable. Check the publisher and source. Catalog installs follow the catalog version. Avoid adding a second Git copy.

## Install from a release

Use Orca Desktop with plugins enabled. The manifest requires **Orca 1.4.300 or later**. This version was checked on Windows with **1.4.329**. Native Chat verification depends on a local Windows index. Remote and WSL workspaces are outside the supported scope.

1. Download [the ZIP and its SHA-256 file](https://github.com/JensenHeDev/codex-relay-guard/releases/tag/v0.11.0). Compare the hash, then extract the archive into an empty folder.
2. From the folder containing `orca-plugin.json`, inspect the version, publisher and [eight permissions](SECURITY.md). Run the install command only if you trust the source.
3. If Orca returns `approval_required`, review the grants and use the exact command from **that install response**. Confirm that `local.codex-relay-guard` is running. No dependency install is needed for the ZIP.

```powershell
Get-FileHash ./codex-relay-guard-0.11.0.zip -Algorithm SHA256
Get-Content ./codex-relay-guard-0.11.0.zip.sha256
Expand-Archive ./codex-relay-guard-0.11.0.zip -DestinationPath ./guard-0.11.0
Set-Location ./guard-0.11.0
orca plugin inspect . --json
orca plugin install . --json
```

**New installs start in monitoring mode.** Auto guard and Automatic relay are both off by default. Review active windows, then enable Auto guard in Settings for stop prompts. Also enable Automatic relay to allow verified successors. Upgrades of the same copy preserve explicitly saved choices. Unset switches default to off. A trusted worker runs with your local user privileges.

## First run

- Click the Codex status item. Open **守护设置 / Settings** and choose **English** under **语言 / Language**. The same section contains the four switches, protection rules and report paths. Pause and error notices stay visible when it closes.
- The two latest relay outcomes appear above the windows. Choose **Show all** for up to 30 records and their handoff links. Select the metrics row to inspect compliance.
- Expand a window for its model, usage and actions. **Full cards** is available for one to four windows. With five or more, choose **Filter** for the full-width filter and search fields. **Locate** sends no input.
- The default stop thresholds are **75 responses or 150K context tokens**. Reconnect messages alone no longer hide a possible stall. A stall alert never restarts a task.
- For one approved plan, authorize an eligible native Chat or start a new staged task. Give each stage an outcome and a check. The default model is `gpt-6.3-astra` with `xhigh` locked for strict models. Read-only audits report in chat.
- During closing, distinguish a background receipt from an exit result. Pending evidence may take up to about two minutes to reconcile. Check the original window before taking any manual action.

## Choose the relay mode first

Both modes require **Auto guard** and **Automatic relay** to be on. **Regular automatic relay** fits ordinary work whose scope may still change. After the current window receives a stop request, Guard opens one successor in the same workspace only when it can verify the handoff, completion state, tool receipts, workspace and delivery evidence. It does not pre-approve a list of stages. `DONE` or `BLOCKED` ends that relay and leaves the next decision to you.

**Authorize stages here** fits a sequence whose scope and acceptance checks are already agreed. On an eligible native Chat card, write one approved stage per line and include the result and check for that stage. Authorization binds the current workspace, branch, Chat, model and effort. Guard advances only this list. Each stage can use up to five windows, the plan lasts up to 12 hours, and the relay limit is the setting between 1 and 48 with a default of 24.

### When to authorize

Click it after you have agreed on the plan and acceptance checks in the original Chat. Confirm the card's workspace, branch, session identifier, model and effort. Both switches must be on. The window should have no stop warning or unfinished tool call and should still be below the continuous-task limits of **65 responses and 150K context tokens**. An active turn receives steering. A verified settled Chat that remains listed receives a new turn, and its authorization entry is available for up to one hour.

Do not authorize while approval or scope is unclear, extra input has changed the task, work is failed or blocked, the card is a read-only audit, Chat identity cannot be unique, another stage plan or delivery is active, or a delivery is still unconfirmed. Do not copy an authorization marker to restart a plan. If the action is missing, Guard could not verify the conditions safely, so inspect the original window and relay history first.

### Guardrails after authorization and how to stop

Each stage receives a fixed scope and a unique marker. Successor windows stay in the same workspace and must not switch models, compact the conversation, open their own windows, grant approval or expand the scope. Guard requires paired coding-tool activity after authorization, a recognized successful check after the last edit and a marked four-section `HANDOFF.md`. Any ambiguity in identity, task, branch, file version, receipt or tool result pauses the plan without a blind retry. Two windows without verifiable progress, five windows on one stage, the 12-hour lifetime or the relay limit also pause it.

Choose **Stop chain** to prevent future launches. Ignoring the window or turning off **Auto guard** or **Automatic relay** also ends the authorization. In-flight tools may finish normally, and turning the switches on again does not restore the old plan. Check the original window and handoff before deciding whether to continue manually.

[Configuration and operating limits](docs/en/README.md#settings) · [Staged work](docs/en/README.md#authorized-stages) · [Troubleshooting](docs/en/README.md#troubleshooting) · [Development and packaging](CONTRIBUTING.md)

Local compliance estimates use local logs only. Guard does not access account scoring or guarantee acceptance. See the [MIT license](LICENSE).

<details>
<summary>Share the project · Social previews</summary>

[English PNG](assets/github/crg-social-preview-en.png) · [中文 PNG](assets/github/crg-social-preview-zh.png) · 1280 × 640

![Codex Relay Guard social preview in English](assets/github/crg-social-preview-en.png)

</details>
