# Status and recovery

[Manual](README.md) · [简体中文](../zh-CN/STATUS.md) · [Home](../../README.en.md) · v0.13.0

## Check the original window first

| Signal | What to do |
| --- | --- |
| Monitoring only, estimated or unbound | Verify the local thread, logs and CLI instance. Never route by title. |
| Waiting, approval or blocked | Resolve it in the source. Previous grants stay paused. If **Review lock** appears when work resumes, follow the [steps for a fresh grant](RELAY.md). |
| Closing, awaiting host or verifying | Wait for receipts. Some late evidence can settle for up to two minutes. |
| Missing tool or background result | Check the original job for writes. Never rerun an uncertain command. |
| Delivery uncertain or interrupted | Check the original Chat or terminal, recent relays and events before acting. |
| Limit or strict alert | Stop new work and verify model, effort and handoff. |

- The main list retires finished cards on the first scan after three minutes. Unresolved alerts stay under Pending reviews until acknowledged. Identified shortfalls can persist after a tab closes or a worker restarts. Resume only for genuine work. Hard-limit sessions are excluded from follow-up.
- Three inputs including one Guard stop show as “2 submitted”. The stop alone does not trigger a warning in this case. The local user record count can include one project instruction.
- A possible stall requires a uniquely matched, complete, open task in the working state. Input, actual response or reasoning events, tool activity and new usage advance the progress clock. Connection retries, generic warnings, metadata and duplicate cumulative snapshots do not. A verified unanswered input can already be stale at first scan. A task marker alone gets a full observation interval. Missing or ambiguous logs cannot establish a stall.
- Waiting, blocking, ending, disappearance, rebinding or a new run resets the observation interval. One notice is issued per stall. A silent long-running tool can also cause this warning. Inspect the original window and connection before acting. This warning does not send input, restart the task or terminate a process.

## Troubleshooting

| Symptom | Check |
| --- | --- |
| No cards or stale readings | Verify the local workspace, active Codex thread, log directory, permissions and complete trailing record. Refresh once. |
| A list appears short | Clear search and filters. Check pagination, hidden warnings and the separate finished count. |
| An unchanged round remains visible | Check the progress timer and original connection. A working host state alone cannot prove a stall. A long silent tool may still be working. |
| No successor | Check host completion, the handoff version, all tool returns, Chat receipt, limits and conflicting work in the same directory. Wait for pending verification. |
| Wrong language in old entries | Check the event date. Historical messages, external text and drafts are preserved. |
| Phone data older than two minutes | Reopen the file. Check desktop availability, registration, ownership and access. |

- Local compliance uses up to 20 recent completed strict main sessions from a pool of up to 50. Subagents, duplicates and incomplete or active logs are excluded. Model violations, compression, missing tool returns and excess rounds take priority. Errors and interruptions can be uncertain. Missing tools, insufficient responses, ambiguous tool evidence, a 15-response boundary and insufficient user roles are classified separately. Uncertain entries are excluded from the ordinary denominator. With 13 passing, four failing and three uncertain sessions, the result is 13/17. The strict comparison counts uncertain entries against the total. Resetting the observation start filters the display without deleting logs.

---

[Stage verification](CHECKS.md) ← [Contents](README.md) → [Models and protection](MODELS.md)
