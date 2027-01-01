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
  <a href="https://github.com/JensenHeDev/codex-relay-guard/releases/tag/v0.14.0"><strong>Download v0.14.0</strong></a> &nbsp;·&nbsp;
  <a href="docs/en/README.md">User guide</a> &nbsp;·&nbsp;
  <a href="CHANGELOG.md">Changelog</a> &nbsp;·&nbsp;
  <a href="SECURITY.md">Security</a> &nbsp;·&nbsp;
  <a href="LICENSE">MIT</a>
</p>

# Codex Relay Guard

**Unofficial community plugin. Not affiliated with or endorsed by OpenAI.**

Monitor local Codex Chat and CLI windows from the Orca sidebar. See which task needs attention, how many responses it has used and how close it is to the context limit. Guard can ask a verified window to finish its work and write `HANDOFF.md`. It opens a successor in the same workspace only after checking the handoff, completion and delivery evidence.

[Install, update and roll back](docs/en/INSTALL.md) · [Sidebar and settings](docs/en/PANEL.md) · [Choose a relay mode](docs/en/RELAY.md) · [Stage verification](docs/en/CHECKS.md) · [Status and recovery](docs/en/STATUS.md) · [Phone reports](docs/en/MOBILE.md)

**New installs monitor only.** Open **Codex** in the status bar and verify your windows before enabling protection and relays.

## Check the destination before sending

Choose **Smart dispatch** and paste a task that names a project or folder. Check the workspace path, then confirm a new window or an eligible original Chat. If the match is ambiguous or missing, select the workspace yourself. For a closed tab, use **Choose an existing Chat** and select a record or paste the full Chat ID or threadId. If delivery is uncertain, check Orca history and avoid resending.

The default stop request comes at **75 responses or 180K context tokens**. At 33 responses and 152K, Guard only shows a warning. Relay chains respect lower custom thresholds. [See unlock and relay conditions](docs/en/RELAY.md)

## Three relay modes

**Regular automatic relay** opens a successor only after a verified stop and handoff. A verified continuation of the same Run directly task keeps that preference. Other regular strict successors review the plan first.

**One task · Continue in a new window** is for one agreed task that may span windows. Enable both switches and open the form on a verified, active Chat or CLI card. Enter the scope and acceptance criteria yourself or choose **Fill from template**. It uses the card’s project name and fills only blank fields. Review both fields, edit as needed and select **Authorize successors only**. This sends no input to the source. Only a verified `CONTINUE` after a Guard stop starts a successor that checks the workspace and proceeds directly. New sessions from Smart dispatch and New task default to Run directly. Choose Review plan first to pause for approval. Neither option grants stage authorization.

**Stage plan · Start here** sends a stage plan to a native Chat. Stages can advance on verified natural completion or continue after a stop.

The **submitted** count excludes Guard stops. **User records** may include one project instruction. Two records meet only this local check. If **Review lock** appears, check the original window. Confirming the unlock allows a [fresh grant](docs/en/RELAY.md). The old plan stays paused and no input is sent.

Both grants last up to 12 hours. Use **Stop chain** to end one. See the [full manual](docs/en/README.md) for model rules and limits.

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

1. Download [the ZIP and its SHA-256 file](https://github.com/JensenHeDev/codex-relay-guard/releases/tag/v0.14.0). Compare the hash, then extract the archive into an empty folder.
2. From the folder containing `orca-plugin.json`, inspect the version, publisher and [eight permissions](SECURITY.md). Run the install command only if you trust the source.
3. If Orca returns `approval_required`, review the grants and use the exact command from **that install response**. Confirm that `local.codex-relay-guard` is running. No dependency install is needed for the ZIP.

```powershell
Get-FileHash ./codex-relay-guard-0.14.0.zip -Algorithm SHA256
Get-Content ./codex-relay-guard-0.14.0.zip.sha256
Expand-Archive ./codex-relay-guard-0.14.0.zip -DestinationPath ./guard-0.14.0
Set-Location ./guard-0.14.0
orca plugin inspect . --json
orca plugin install . --json
```

**New installs start in monitoring mode.** Auto guard and Automatic relay are both off by default. Review active windows, then enable Auto guard in Settings for stop prompts. Also enable Automatic relay to allow verified successors. Upgrades of the same copy preserve explicitly saved choices. Unset switches default to off. A trusted worker runs with your local user privileges.

## First run

- Click the Codex status item. Open **守护设置** and choose **English** under **语言 / Language**. The section is called **Guard settings** in English. The same section contains the four switches, protection rules and report paths. Pause and error notices stay visible when it closes.
- The two latest relay outcomes appear above the windows. Choose **Show all** for up to 30 records and their handoff links. Select the metrics row to inspect compliance.
- Expand a window for its model, usage and actions. **Full cards** is available for one to four windows. With five or more, choose **Filter** for the full-width filter and search fields. **Locate** sends no input.
- Finished cards leave the main list after about three minutes. Unresolved alerts stay in **Pending reviews**. Reconnect messages alone no longer hide a possible stall. A stall alert never restarts a task.
- For one approved plan, authorize an eligible native Chat or start a new staged task. Give each stage an outcome and a check. The default model is `gpt-6.3-astra` with `xhigh` locked for strict models. Read-only audits report in chat.
- During closing, distinguish a background receipt from an exit result. Pending evidence may take up to about two minutes to reconcile. Check the original window before taking any manual action.

Local compliance estimates use local logs only. Guard does not access account scoring or guarantee acceptance. See the [MIT license](LICENSE).

<details>
<summary>Share the project · Social previews</summary>

[English PNG](assets/github/crg-social-preview-en.png) · [中文 PNG](assets/github/crg-social-preview-zh.png) · 1280 × 640

![Codex Relay Guard social preview in English](assets/github/crg-social-preview-en.png)

</details>
