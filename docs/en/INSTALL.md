# Install, upgrade and roll back

[Manual](README.md) · [简体中文](../zh-CN/INSTALL.md) · [Home](../../README.en.md) · v0.14.0

The manifest targets Orca 1.4.300 and newer. This guide describes Windows desktop 1.4.329. Native Chat verification needs the local Windows index and a runtime with built-in SQLite. Keep the application and CLI on the same host. A local folder or worktree and readable Codex session logs are required. The plugin does not control WSL or remote workspaces.

## Community catalog

Search for **Codex Relay Guard** in Orca Settings → Plugins. Enable the plugin system and check the source `JensenHeDev/codex-relay-guard`, version and grants. If the listing is missing or behind, check `orca plugin list --json` first. For a new install choose one route below. For an existing catalog install use the store update or the actual plugin key with the update command. A GitHub release does not guarantee immediate catalog availability.

## GitHub

Choose the GitHub route or the release ZIP. **If you already use a local folder, install the new ZIP over that copy.** Git installs use the repository owner as publisher. Folder installs use `local.codex-relay-guard`. Running both can duplicate stop requests, relays or reports. Before changing channels, let deliveries finish and disable the old copy. Uninstalling can delete preferences, history and delivery records. Separate plugin keys do not share data automatically.

```powershell
orca plugin install https://github.com/JensenHeDev/codex-relay-guard --json
orca plugin list --json
```

Without a ref, Orca prefers the latest version tag. Verify publisher `JensenHeDev`, repository, version and [eight capabilities](../../SECURITY.md). For approval use the exact command in the current response. For subsequent updates, replace the placeholder with the installed `pluginKey` from the list.

```powershell
orca plugin update "<pluginKey>" --json
```

A version tag tracks newer tags. A branch follows its latest commit and a commit pin stays fixed. Verify the version and a single running worker after updating. Community listings can lag or be unavailable. Check the publisher and source. Catalog installs follow the catalog version. Avoid adding a second Git copy.

## Local ZIP or source

Download both the ZIP and its checksum from [v0.14.0](https://github.com/JensenHeDev/codex-relay-guard/releases/tag/v0.14.0). Check the source first. Run this from the download directory. For clean source use only the last two commands. No development dependencies are needed.

```powershell
$zip = 'codex-relay-guard-0.14.0.zip'
$expected = ((Get-Content -Raw "$zip.sha256") -split '\s+')[0]
if ((Get-FileHash $zip -Algorithm SHA256).Hash -ne $expected) { throw 'SHA-256 mismatch' }
Expand-Archive $zip -DestinationPath ./guard-0.14.0
Set-Location ./guard-0.14.0
orca plugin inspect . --json
orca plugin install . --json
```

Code plugins usually return `approval_required` and exit 3 before installation. Check the file count, publisher, version and all eight capabilities, then use the exact command in `error.data.command`. The approval fingerprint applies only to this operation and file set. Never substitute a content hash. If disabled, run `orca plugin enable local.codex-relay-guard --json`, reviewing any new approval request. Use `orca plugin open local.codex-relay-guard --panel codex-relay-guard --json` to open it and `orca plugin disable local.codex-relay-guard --json` to disable it. Substitute the actual key for other channels.

## Upgrades and rollback

Version 0.13.0 uses 75 responses and 180K context by default. An explicitly saved 150K setting still applies. To use the new default, set `warningTokensK` to 180 in Orca. A running relay always uses the lower of each configured value and its cap.

Let all relays, closing turns and deliveries finish. Turn off mobile reports and check the disabled notices on all three pages. Record explicit settings. Keep the [original v0.12.0 archive](https://github.com/JensenHeDev/codex-relay-guard/releases/tag/v0.12.0) and checksum. Rolling back code does not restore earlier data. Clearing history does not restore settings.

- Local installs use the same steps for upgrades or rollback. Replace every version in the ZIP example, use an empty directory and install over the same local key.
- GitHub users can reinstall the tag below. For catalog installs prefer an earlier catalog version when available. Otherwise confirm the exact key and repository before using the Git tag. This can change the update source. If the keys differ, disable the old copy first. Data stays with its key.

```powershell
orca plugin install JensenHeDev/codex-relay-guard@v0.12.0 --json
```

Run `orca plugin list --json`. Verify version, source, one running worker and no development override. Review settings, windows and history before restoring reports. On `approval_stale`, review the new response. If installation fails, check the list before trying again.

---

[All topics](README.md) · [Next · Sidebar and settings](PANEL.md)
