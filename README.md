<p align="center">
  <strong>English</strong> &nbsp;·&nbsp; <a href="README.zh-CN.md">简体中文</a>
</p>

<p align="center">
  <img src="assets/github/crg-hero-banner-en.jpg" width="100%" alt="Codex Relay Guard · Local Codex session monitoring and handoffs for Orca">
</p>

<p align="center">
  <a href="https://github.com/JensenHeDev/codex-relay-guard/releases/tag/v0.10.0"><strong>Download v0.10.0</strong></a> &nbsp;·&nbsp;
  <a href="docs/en/README.md">User guide</a> &nbsp;·&nbsp;
  <a href="CHANGELOG.md">Changelog</a> &nbsp;·&nbsp;
  <a href="SECURITY.md">Security</a> &nbsp;·&nbsp;
  <a href="LICENSE">MIT</a>
</p>

# Codex Relay Guard

Monitor local Codex Chat and CLI windows from the Orca sidebar. See which task needs attention, how many responses it has used and how close it is to the context limit. Guard can ask a verified window to finish its work and write `HANDOFF.md`. It opens a successor in the same workspace only after checking the handoff, completion and delivery evidence.

## Install from a release

Use Orca Desktop with plugins enabled. The manifest requires **Orca 1.4.300 or later**. This version was checked on Windows with **1.4.329**. Native Chat verification depends on a local Windows index. Remote and WSL workspaces are outside the supported scope.

1. Download [the ZIP and its SHA-256 file](https://github.com/JensenHeDev/codex-relay-guard/releases/tag/v0.10.0). Compare the hash, then extract the archive into an empty folder.
2. From the folder containing `orca-plugin.json`, inspect the version, publisher and [eight permissions](SECURITY.md). Run the install command only if you trust the source.
3. If Orca returns `approval_required`, review the grants and use the exact command from **that install response**. Confirm that `local.codex-relay-guard` is running. No dependency install is needed for the ZIP.

```powershell
Get-FileHash ./codex-relay-guard-0.10.0.zip -Algorithm SHA256
Get-Content ./codex-relay-guard-0.10.0.zip.sha256
Expand-Archive ./codex-relay-guard-0.10.0.zip -DestinationPath ./guard-0.10.0
Set-Location ./guard-0.10.0
orca plugin inspect . --json
orca plugin install . --json
```

**Automatic protection and relay are enabled by default.** Review active windows before enabling the plugin. Disable automatic protection for observation only, or turn off automatic relay to keep stop prompts without opening successors. A trusted worker runs with your local user privileges.

## First run

- Click the Codex status item. Set **界面与指令语言 / Language** to **English**. Simplified Chinese is the default. New prompts, notifications and phone reports follow the selection.
- Review the active and finished counts. With five or more cards, use the full-width filter and search fields. Expand a card to see exact counts, model evidence and available actions. **Locate** does not send input.
- The default stop thresholds are **75 responses or 150K context tokens**. Reconnect messages alone no longer hide a possible stall. A stall alert never restarts a task.
- For one approved plan, authorize an eligible native Chat or start a new staged task. Give each stage an outcome and a check. The default model is `gpt-6.3-astra` with `xhigh` locked for strict models. Read-only audits report in chat.
- During closing, distinguish a background receipt from an exit result. Pending evidence may take up to about two minutes to reconcile. Check the original window before taking any manual action.

[Configuration and operating limits](docs/en/README.md#settings) · [Staged work](docs/en/README.md#authorized-stages) · [Troubleshooting](docs/en/README.md#troubleshooting) · [Development and packaging](CONTRIBUTING.md)

Local compliance estimates use local logs only. Guard does not access account scoring or guarantee acceptance. See the [MIT license](LICENSE).

<details>
<summary>Share the project · Social previews</summary>

[English PNG](assets/github/crg-social-preview-en.png) · [中文 PNG](assets/github/crg-social-preview-zh.png) · 1280 × 640

![Codex Relay Guard social preview in English](assets/github/crg-social-preview-en.png)

</details>
