# Models and protection

[Manual](README.md) · [简体中文](../zh-CN/MODELS.md) · [Home](../../README.en.md) · v0.14.0

## New tasks and protection

Select a local workspace and choose a handoff, feature, read-only audit or final review preset. Each has its own draft. Read-only audits report in chat without creating a handoff or opening a successor. This is a prompt convention. Worker permissions remain unchanged.

Strict models include the GPT-6.3 family and exact, case-insensitive aliases separated by commas or whitespace. Strict launches lock effort to `xhigh`. Run directly is the default. Review plan first requests a read-only proposal and waits for approval. Ordinary general models may proceed directly and accept `auto`, `low`, `medium`, `high`, `xhigh` or `max` when supported. With `auto`, the worker omits an explicit effort. Relays prefer a verified model and its associated effort. A launch request is separate from observed runtime evidence.

Open **Details** below the card controls to compare the observed model and effort with any launch requirement shown there. Strict rule alerts remain visible when you close the details.

**Submitted** merges adjacent task, message and user events for the same input and excludes recognized Guard stops. **User records** counts messages logged with the user role. A single qualifying project instruction before the first response can count once. Environment blocks, stop prompts and task events alone do not count as user records.

For example, one submission plus a project instruction can show “1 submitted” and “User records 2 · Local minimum met (2+)”. This meets only the local two-record threshold. It cannot establish who typed the messages or guarantee platform acceptance.

| Condition | Action |
| --- | --- |
| Normal threshold | Request a handoff on either configured threshold. If delivery is unsafe, show a manual review warning. |
| Strict or protected session | Require completed tool evidence and at least 16 confirmed responses with two user-role records for strict continuation. A model switch, mismatch or effort violation can prevent relay even after switching back. |
| New input after a verified stop | A separate final warning can fire once at 85 responses or 225K context after a new non-Guard input and a distinct task ID. It requires evidence the earlier stop completed. It never opens another window. At an estimated 99 responses it only warns. |
| Hard boundary | At 100 responses for protected sessions or 250K context for any model, withhold further stop prompts. A pending usage record can already block delivery. Other clients can still send messages. |
| General model | Keep normal stop, stall and completion checks. No strict response minimum, 100-response ceiling or final 85/225K stop applies. |

An explicitly identified Pirten provider adds strict response and tool safeguards without forcing a different model's effort. Unknown models get conservative limits. A single large response or polling delay may cross a boundary. Guard never switches a running model, rewrites the Codex configuration or compresses a conversation.

Some CLI features can issue auxiliary requests to other models. A provider may route unsupported models differently. Review provider rules and `codex features list` locally. Requests with no local log are invisible to Guard. No local metric establishes account eligibility or online acceptance.

## CLI background requests

Before use, check the provider's supported models and fallback rules. Some auxiliary CLI operations can request a smaller model independently. If the service silently redirects those requests, separate short sessions can appear without local task history. Use `codex --version` and `codex features list` locally. Disable only features confirmed to be unnecessary and responsible. Avoid probe messages. A host switching from Chat to CLI is different from provider routing. Neither selecting Chat nor fixing a model rules out auxiliary requests. Guard does not intercept traffic or edit provider settings.

---

[Status and recovery](STATUS.md) ← [Contents](README.md) → [Phone reports](MOBILE.md)
