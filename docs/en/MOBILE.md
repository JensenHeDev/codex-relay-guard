# Phone reports

[Manual](README.md) · [简体中文](../zh-CN/MOBILE.md) · [Home](../../README.en.md) · v0.14.0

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

The meters use the effective thresholds for each window. With defaults of 75 responses and 180K context tokens, 60 responses and 179,999 tokens show 80% and 99%. The warning at 80% does not send a stop request.

Changes normally coalesce over ten seconds. Unchanged pages refresh about once a minute. Completed windows can remain for five minutes, interruptions for ten. File ownership checks reject unrelated files, symlinks and oversized files. Turning reports off attempts to replace owned pages with a disabled notice on the next normal scan. Do this before removing the folder or disabling the plugin. The pages contain short project and branch names. Keep access private. Continue conversations in the original Orca thread or terminal.

Status, Alerts and Relays share the sidebar’s progress and history rules. The reports omit grant text and cannot authorize or stop work.

---

[Models and protection](MODELS.md) ← [Contents](README.md) → [How it works and permissions](INTERNALS.md)
